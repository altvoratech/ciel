package projectmap

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync/atomic"

	"github.com/altvoratech/ciel/internal/config"
	"github.com/altvoratech/ciel/internal/executor"
)

// StartDaemon opens the native inventory at the trusted binary directory, never a query path.
func StartDaemon(ctx context.Context, binDir string) (*executor.Client, error) {
	name := "pi-env"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	client, err := executor.Start(ctx, filepath.Join(binDir, name))
	if err != nil {
		return nil, fmt.Errorf("start pi-env: %w", err)
	}
	return client, nil
}

func listRequest(root string) []byte {
	list, _ := json.Marshal(map[string]any{"op": "listFiles", "path": root, "exclude": Excluded, "maxEntries": 150000, "maxBytes": 12 << 20, "timeoutMs": 30000})
	return list
}

func decodeInventory(f executor.Frame) ([]string, error) {
	var result struct {
		Truncated bool
		Count     *int
	}
	if f.Kind != executor.Result || json.Unmarshal(f.JSON, &result) != nil || result.Truncated ||
		result.Count == nil || *result.Count < 0 || *result.Count > 150000 || bytes.Count(f.Payload, []byte{0}) != *result.Count || len(f.Payload) > 0 && f.Payload[len(f.Payload)-1] != 0 {
		return nil, errors.New("incomplete project inventory")
	}
	names := make([]string, 0, *result.Count)
	for len(f.Payload) > 0 {
		record, rest, _ := bytes.Cut(f.Payload, []byte{0})
		f.Payload = rest
		if len(record) < 2 || !bytes.ContainsRune([]byte("fdl"), rune(record[0])) || !fs.ValidPath(string(record[1:])) || string(record[1:]) == "." {
			return nil, errors.New("invalid project inventory entry")
		}
		if record[0] == 'f' {
			names = append(names, string(record[1:]))
		}
	}
	slices.Sort(names)
	return names, nil
}

// ScannerFiles applies the map's privacy exclusions even without opening a database.
func ScannerFiles(ctx context.Context, binDir string, p config.Project) ([]string, error) {
	names, err := ListOnce(ctx, binDir, p.CWD)
	if err != nil {
		return nil, err
	}
	profile, err := filepath.EvalSymlinks(p.Profile)
	if os.IsNotExist(err) {
		profile = p.Profile
	} else if err != nil {
		return nil, err
	}
	rel, err := filepath.Rel(p.CWD, profile)
	if err != nil {
		return nil, err
	}
	rel = filepath.ToSlash(rel)
	return slices.DeleteFunc(names, func(name string) bool { return !allowed(name, rel) }), nil
}

// ListOnce does not create a watcher, SQLite index or profile.
func ListOnce(ctx context.Context, binDir, root string) ([]string, error) {
	client, err := StartDaemon(ctx, binDir)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	if err := client.Send(executor.Frame{ID: 2, Kind: executor.Request, JSON: listRequest(root)}); err != nil {
		return nil, err
	}
	f, err := client.Receive()
	if err != nil {
		return nil, err
	}
	if f.ID != 2 {
		return nil, errors.New("unexpected inventory response")
	}
	return decodeInventory(f)
}

// WatchInventory owns the receive loop for this client until disconnection.
func WatchInventory(ctx context.Context, stop context.CancelFunc, client *executor.Client, root string) Inventory {
	target := map[string]any{"path": root, "recursive": true, "exclude": map[string]any{"hidden": false, "names": Excluded}}
	watch, _ := json.Marshal(map[string]any{"op": "watch", "targets": []any{target}})
	list := listRequest(root)
	var generation atomic.Uint64
	frames := make(chan executor.Frame)
	go func() {
		defer stop()
		if client.Send(executor.Frame{ID: 2, Kind: executor.Request, JSON: watch}) != nil {
			return
		}
		for {
			f, err := client.Receive()
			if err != nil {
				return
			}
			if f.ID == 2 {
				var event struct {
					Kind, Mode string
					Overflow   bool
				}
				if f.Kind != executor.Event || json.Unmarshal(f.JSON, &event) != nil || event.Kind == "error" || event.Overflow || event.Mode == "polling" {
					generation.Store(0)
				} else if event.Kind == "ready" || generation.Load() != 0 {
					generation.Add(1)
				}
				continue
			}
			select {
			case frames <- f:
			case <-ctx.Done():
				return
			}
		}
	}()
	id := uint32(2)
	return func(request context.Context) ([]string, uint64, error) {
		before := generation.Load()
		id++
		if err := client.Send(executor.Frame{ID: id, Kind: executor.Request, JSON: list}); err != nil {
			return nil, 0, err
		}
		for {
			select {
			case <-request.Done():
				_ = client.Send(executor.Frame{ID: id, Kind: executor.Cancel, JSON: json.RawMessage(`{}`)})
				return nil, 0, request.Err()
			case <-ctx.Done():
				return nil, 0, executor.ErrLost
			case f := <-frames:
				if f.ID != id {
					continue
				} // late reply to a cancelled walk
				names, err := decodeInventory(f)
				return names, before, err
			}
		}
	}
}
