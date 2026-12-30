package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	msgTypeJSON = 0x02
	maxMsgLen   = 0xFFFFFF
)

var errMessageTooLarge = errors.New("message too large")

// readFramedMsg reads car-assist's 4-byte framing: [msgType: u8][len: u24 LE][payload].
func readFramedMsg(r io.Reader) (byte, []byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	msgType := hdr[0]
	length := int(hdr[1]) | int(hdr[2])<<8 | int(hdr[3])<<16
	if length < 0 || length > maxMsgLen {
		return msgType, nil, fmt.Errorf("invalid frame len=%d type=%d", length, msgType)
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return msgType, nil, err
		}
	}
	return msgType, payload, nil
}

// writeFramedMsg writes car-assist's 4-byte framing: [msgType: u8][len: u24 LE][payload].
func writeFramedMsg(w io.Writer, msgType byte, payload []byte) error {
	if len(payload) > maxMsgLen {
		return errMessageTooLarge
	}
	frame := make([]byte, 4+len(payload))
	frame[0] = msgType
	n := len(payload)
	frame[1] = byte(n)
	frame[2] = byte(n >> 8)
	frame[3] = byte(n >> 16)
	copy(frame[4:], payload)
	_, err := w.Write(frame)
	return err
}

func writeJSONMsg(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeFramedMsg(w, msgTypeJSON, b)
}

// readOggOpusPackets parses a raw Ogg stream (verified from car-assist UNI stream 2
// starting with ASCII "OggS") and invokes onPacket for each complete Opus packet.
// If tee is non-nil, all raw bytes read from r are also written to tee.
func readOggOpusPackets(r io.Reader, tee io.Writer, onPacket func(pkt []byte, isHeader bool) error) error {
	if tee != nil {
		r = io.TeeReader(r, tee)
	}
	var hdr [27]byte
	var segBuf [255]byte
	var cur []byte

	for {
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		if string(hdr[0:4]) != "OggS" {
			return fmt.Errorf("expected OggS magic, got %q", hdr[0:4])
		}
		nSegs := int(hdr[26])
		if _, err := io.ReadFull(r, segBuf[:nSegs]); err != nil {
			return err
		}
		pageDataLen := 0
		for i := 0; i < nSegs; i++ {
			pageDataLen += int(segBuf[i])
		}
		pageData := make([]byte, pageDataLen)
		if pageDataLen > 0 {
			if _, err := io.ReadFull(r, pageData); err != nil {
				return err
			}
		}

		offset := 0
		for i := 0; i < nSegs; i++ {
			l := int(segBuf[i])
			if len(cur)+l > 1<<20 {
				return fmt.Errorf("oversized Ogg packet")
			}
			cur = append(cur, pageData[offset:offset+l]...)
			offset += l
			if l < 255 {
				pkt := make([]byte, len(cur))
				copy(pkt, cur)
				cur = cur[:0]
				isHdr := bytes.HasPrefix(pkt, []byte("OpusHead")) || bytes.HasPrefix(pkt, []byte("OpusTags"))
				if onPacket != nil {
					if err := onPacket(pkt, isHdr); err != nil {
						return err
					}
				}
			}
		}
	}
}

var oggCRCTable = func() [256]uint32 {
	var t [256]uint32
	for i := 0; i < 256; i++ {
		r := uint32(i) << 24
		for j := 0; j < 8; j++ {
			if (r & 0x80000000) != 0 {
				r = (r << 1) ^ 0x04c11db7
			} else {
				r <<= 1
			}
		}
		t[i] = r
	}
	return t
}()

func oggPageCRC(hdr, segs, data []byte) uint32 {
	var crc uint32
	for _, buf := range [][]byte{hdr, segs, data} {
		for _, b := range buf {
			crc = (crc << 8) ^ oggCRCTable[byte(crc>>24)^b]
		}
	}
	return crc
}

// rewriteOggStreamForOpusdec copies a car-assist Ogg Opus stream to w while fixing
// Tesla's buggy granulepos (car-assist increments by 960 @ 16kHz per 60ms frame instead of
// the Ogg Opus spec's 2880 @ 48kHz, causing libopusfile/opusdec to reject the stream).
func rewriteOggStreamForOpusdec(r io.Reader, w io.Writer) (int64, error) {
	var hdr [27]byte
	var segBuf [255]byte
	var total int64
	var granule uint64

	for {
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			if err == io.EOF {
				return total, nil
			}
			return total, err
		}
		if string(hdr[0:4]) != "OggS" {
			return total, fmt.Errorf("expected OggS magic, got %q", hdr[0:4])
		}
		nSegs := int(hdr[26])
		segs := segBuf[:nSegs]
		if _, err := io.ReadFull(r, segs); err != nil {
			return total, err
		}
		pageDataLen := 0
		for i := 0; i < nSegs; i++ {
			pageDataLen += int(segs[i])
		}
		pageData := make([]byte, pageDataLen)
		if pageDataLen > 0 {
			if _, err := io.ReadFull(r, pageData); err != nil {
				return total, err
			}
		}

		isHdr := bytes.HasPrefix(pageData, []byte("OpusHead")) || bytes.HasPrefix(pageData, []byte("OpusTags"))
		if isHdr {
			binary.LittleEndian.PutUint64(hdr[6:14], 0)
		} else {
			// Count completed Opus packets on this page (each 60ms frame = 2880 samples @ 48kHz).
			pkts := 0
			for i := 0; i < nSegs; i++ {
				if segs[i] < 255 {
					pkts++
				}
			}
			if pkts == 0 {
				pkts = 1
			}
			granule += uint64(pkts) * 2880
			binary.LittleEndian.PutUint64(hdr[6:14], granule)
		}
		// Recompute Ogg CRC32 with bytes[22:26] zeroed.
		hdr[22], hdr[23], hdr[24], hdr[25] = 0, 0, 0, 0
		crc := oggPageCRC(hdr[:], segs, pageData)
		binary.LittleEndian.PutUint32(hdr[22:26], crc)

		for _, part := range [][]byte{hdr[:], segs, pageData} {
			n, err := w.Write(part)
			total += int64(n)
			if err != nil {
				return total, err
			}
		}
	}
}

// repackOggOnePacketPerPage reads an Ogg Opus stream (e.g. from opusenc) and emits
// a new Ogg Opus stream where EVERY Opus packet lives in its own OggS page.
// Tesla's opusutils.DecodeOggOpusToPcm passes each page payload directly to opus_decode(),
// so multi-packet pages cause "opus: corrupted stream".
func repackOggOnePacketPerPage(r io.Reader, w io.Writer, granuleStep uint64) (int64, error) {
	const serial uint32 = 0x5445534c // "TESL"
	if granuleStep == 0 {
		granuleStep = 960 // 20ms @ 48kHz
	}
	var pageSeq uint32
	var granule uint64
	var total int64

	err := readOggOpusPackets(r, nil, func(pkt []byte, isHeader bool) error {
		var hdr [27]byte
		copy(hdr[0:4], "OggS")
		hdr[4] = 0 // version
		if pageSeq == 0 {
			hdr[5] = 0x02 // BOS
		}
		if isHeader {
			binary.LittleEndian.PutUint64(hdr[6:14], 0)
		} else {
			granule += granuleStep
			binary.LittleEndian.PutUint64(hdr[6:14], granule)
		}
		binary.LittleEndian.PutUint32(hdr[14:18], serial)
		binary.LittleEndian.PutUint32(hdr[18:22], pageSeq)
		pageSeq++

		// Build lacing values for this single packet.
		rem := len(pkt)
		var segs []byte
		for rem >= 255 {
			segs = append(segs, 255)
			rem -= 255
		}
		segs = append(segs, byte(rem))
		hdr[26] = byte(len(segs))

		crc := oggPageCRC(hdr[:], segs, pkt)
		binary.LittleEndian.PutUint32(hdr[22:26], crc)

		page := make([]byte, 0, 27+len(segs)+len(pkt))
		page = append(page, hdr[:]...)
		page = append(page, segs...)
		page = append(page, pkt...)
		n, werr := w.Write(page)
		total += int64(n)
		return werr
	})
	return total, err
}
