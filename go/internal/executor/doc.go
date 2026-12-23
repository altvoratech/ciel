// Package executor drives one local Rust daemon for authorized operations.
// Handles and in-flight requests die with the connection. Never replay a write.
package executor
