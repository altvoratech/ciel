package executor

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"
)

const (
	Request byte = 1 + iota
	Result
	Failure
	Event
	Cancel
	ping
	maxFrame = 16 << 20
)

// Frame keeps file content and process output out of JSON.
type Frame struct {
	Kind    byte
	ID      uint32
	JSON    json.RawMessage
	Payload []byte
}

var errFrame = errors.New("invalid executor frame")

func ReadFrame(r io.Reader) (Frame, error) {
	var header [13]byte
	if _, err := io.ReadFull(r, header[:4]); err != nil {
		return Frame{}, err
	}
	n := binary.BigEndian.Uint32(header[:])
	if n < 9 || n > maxFrame {
		return Frame{}, errFrame
	}
	if _, err := io.ReadFull(r, header[4:]); err != nil {
		return Frame{}, err
	}
	j := binary.BigEndian.Uint32(header[9:])
	if j < 2 || j > n-9 {
		return Frame{}, errFrame
	}
	body := make([]byte, n-9)
	if _, err := io.ReadFull(r, body); err != nil {
		return Frame{}, err
	}
	if body[0] != '{' || !utf8.Valid(body[:j]) || !json.Valid(body[:j]) {
		return Frame{}, errFrame
	}
	return Frame{header[4], binary.BigEndian.Uint32(header[5:]), body[:j], body[j:]}, nil
}

func (f Frame) Write(w io.Writer) error {
	size := 9 + len(f.JSON) + len(f.Payload)
	if size > maxFrame {
		return errFrame
	}
	var header [13]byte
	binary.BigEndian.PutUint32(header[:], uint32(size))
	header[4] = f.Kind
	binary.BigEndian.PutUint32(header[5:], f.ID)
	binary.BigEndian.PutUint32(header[9:], uint32(len(f.JSON)))
	for _, b := range [][]byte{header[:], f.JSON, f.Payload} {
		if len(b) > 0 {
			if n, err := w.Write(b); err != nil {
				return err
			} else if n != len(b) {
				return io.ErrShortWrite
			}
		}
	}
	return nil
}
