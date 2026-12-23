//go:build !linux

package projectmap

import "os"

// Recheck content on platforms without the Linux change timestamp.
func unchanged(a, b os.FileInfo) bool { return false }
