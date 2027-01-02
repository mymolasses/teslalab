package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"time"
)

type Config struct {
	CaptionOffset int    `json:"caption_offset_ms"`
	HeyGrok       bool   `json:"hey_grok"`
	ListenAddr    string `json:"listen_addr"`
	AdminAddr     string `json:"admin_addr"`
	CertDir       string `json:"cert_dir"`
	BaseCAFile    string `json:"base_ca_file"`
	BundleCAOut   string `json:"bundle_ca_out"`
	GeminiAPIKey  string `json:"gemini_api_key"`
	GeminiModel   string `json:"gemini_model"`
	GeminiVoice   string `json:"gemini_voice"`
	ProxyURL      string `json:"proxy_url"`
	SystemPrompt  string `json:"system_prompt"`
	DumpOggDir    string `json:"dump_ogg_dir"`
	FFmpegPath           string `json:"ffmpeg_path"`
	LogPath              string `json:"log_path"`
	VADSilenceDurationMs int    `json:"vad_silence_duration_ms,omitempty"`
	VADPrefixPaddingMs   int    `json:"vad_prefix_padding_ms,omitempty"`
	VADStartSensitivity  string `json:"vad_start_sensitivity,omitempty"`
	VADEndSensitivity    string `json:"vad_end_sensitivity,omitempty"`
	VADActivityHandling  string `json:"vad_activity_handling,omitempty"`
}

func defaultConfig() Config {
	return Config{
		ListenAddr:   "127.0.0.1:18113",
		AdminAddr:    "127.0.0.1:18114",
		CertDir:      "/run/gemini-proxy",
		BaseCAFile:   "/usr/share/tesla-certificates/combined/ServicesCAsPrd.pem",
		BundleCAOut:  "/tmp/car-assist/ServicesCAsPrd.pem",
		GeminiAPIKey: os.Getenv("GEMINI_API_KEY"),
		GeminiModel:  "gemini-3.1-flash-live-preview",
		GeminiVoice:  "Kore",
		SystemPrompt: "你是特斯拉车机语音助手，名叫 Grok。请用类似 xAI Grok 原生语音的说话风格与语调：自然随性、松弛有质感、略带一点聪明幽默和微哑磁性，像真实朋友在车里聊天一样，不要像播音腔或机械客服。全程使用标准、地道、自然流畅的中国大陆普通话发言，不要带外国口音或港台腔。回答简短口语化，适合行车时收听，不要使用 Markdown 或列表符号。",
		FFmpegPath:   "ffmpeg",
	}
}

func loadConfigFile(path string, cfg *Config) error {
	if path == "" {
		return nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, cfg)
}

// ensureCerts reuses existing CA/server certs if valid, or generates a fresh pair.
func ensureCerts(dir string) (tls.Certificate, []byte, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return tls.Certificate{}, nil, err
	}
	caPath := filepath.Join(dir, "ca.pem")
	srvCertPath := filepath.Join(dir, "server.pem")
	srvKeyPath := filepath.Join(dir, "server.key")

	if caPEM, err1 := os.ReadFile(caPath); err1 == nil {
		if certPEM, err2 := os.ReadFile(srvCertPath); err2 == nil {
			if keyPEM, err3 := os.ReadFile(srvKeyPath); err3 == nil {
				if pair, err4 := tls.X509KeyPair(certPEM, keyPEM); err4 == nil {
					return pair, caPEM, nil
				}
			}
		}
	}

	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "TeslaLab Gemini Proxy CA"},
		NotBefore:             time.Now().Add(-24 * time.Hour),
		NotAfter:              time.Now().Add(3650 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	caPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
	if err := os.WriteFile(caPath, caPEM, 0o644); err != nil {
		return tls.Certificate{}, nil, err
	}

	srvKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	srvTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-24 * time.Hour),
		NotAfter:     time.Now().Add(3650 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames: []string{
			"localhost",
			"assistant-api.prd.cnn1.vn.cloud.tesla.cn",
			"assistant-api.prd.na.vn.cloud.tesla.com",
			"assistant-api.prd.euw1.vn.cloud.tesla.com",
		},
	}
	srvDER, err := x509.CreateCertificate(rand.Reader, srvTmpl, caCert, &srvKey.PublicKey, caKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	srvKeyDER, err := x509.MarshalECPrivateKey(srvKey)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srvDER})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: srvKeyDER})
	if err := os.WriteFile(srvCertPath, certPEM, 0o644); err != nil {
		return tls.Certificate{}, nil, err
	}
	if err := os.WriteFile(srvKeyPath, keyPEM, 0o600); err != nil {
		return tls.Certificate{}, nil, err
	}
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	return pair, caPEM, err
}

// buildCABundle concatenates Tesla's original combined CA bundle with our local CA.
func buildCABundle(baseCAFile, outPath string, caPEM []byte) error {
	if outPath == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o770); err != nil {
		return err
	}
	var combined []byte
	if baseCAFile != "" {
		base, err := os.ReadFile(baseCAFile)
		if err != nil {
			return fmt.Errorf("read base CA %s: %w", baseCAFile, err)
		}
		combined = append(combined, base...)
		if len(combined) > 0 && combined[len(combined)-1] != '\n' {
			combined = append(combined, '\n')
		}
	}
	combined = append(combined, caPEM...)
	if err := os.WriteFile(outPath, combined, 0o644); err != nil {
		return fmt.Errorf("write bundle CA %s: %w", outPath, err)
	}
	return nil
}
