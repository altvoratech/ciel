// Private session worker. Only AgentSession writes the conversation.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"time"

	"github.com/altvoratech/ciel/internal/approval"
)

func main() {
	if err := serve(os.Stdin, os.Stdout); err != nil {
		os.Exit(1)
	}
}

func serve(in io.Reader, out io.Writer) error {
	lines := bufio.NewScanner(in)
	lines.Buffer(nil, 4<<20)
	encoder := json.NewEncoder(out)
	var gate approval.Gate
	for lines.Scan() {
		var req approval.Request
		if err := json.Unmarshal(lines.Bytes(), &req); err != nil {
			return err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		reply := gate.Handle(ctx, req)
		cancel()
		if err := encoder.Encode(reply); err != nil {
			return err
		}
	}
	return lines.Err()
}
