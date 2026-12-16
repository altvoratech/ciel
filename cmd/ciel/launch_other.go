//go:build !unix

package main

import (
	"errors"
	"os"
	"os/exec"
	"os/signal"
)

func launchCLI(entry string, args []string) error {
	cmd := exec.Command("node", append([]string{entry}, args...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	interrupt := make(chan os.Signal, 1)
	signal.Notify(interrupt, os.Interrupt)
	defer signal.Stop(interrupt)
	err := cmd.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		os.Exit(exit.ExitCode())
	}
	return err
}
