package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestStream(t *testing.T) {
	var out bytes.Buffer
	err := serve(strings.NewReader("{\"id\":1,\"type\":\"evaluate\"}\n{\"id\":2}\n{"), &out)
	if err == nil || strings.Count(out.String(), "\n") != 2 || !strings.Contains(out.String(), `"status":"deny"`) ||
		!strings.Contains(out.String(), `"id":2,"status":"invalid"`) {
		t.Fatal(out.String(), err)
	}
}
