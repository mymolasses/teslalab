//go:build !linux || !amd64

package main

import "os/exec"

func bindLifetime(*exec.Cmd) {}
func runKeyword()            {}
