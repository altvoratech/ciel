package server

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/altvoratech/ciel/internal/config"
)

type object = map[string]any

var validID = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
var asset = regexp.MustCompile(`^/assets/[\w.-]+\.(css|js)$`)

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}
func problem(w http.ResponseWriter, status int, message string) {
	respond(w, status, object{"error": message, "ok": false})
}

// Web serves only the checkout build. Health checks don't open the user's profile.
func Web(ctx context.Context, host string) (http.Handler, func()) {
	mux := http.NewServeMux()
	mux.Handle("/healthz", Handler())
	h := &hub{ctx: ctx}
	init := sync.OnceValue(func() error {
		rt, err := config.LoadRuntime()
		if err != nil {
			return err
		}
		h.entry = rt.RPCEntry
		h.project, err = config.CurrentProject()
		if err != nil {
			return err
		}
		return h.open(ctx)
	})
	exe, _ := os.Executable()
	dist := filepath.Join(filepath.Dir(exe), "..", "web", "dist")
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || asset.MatchString(r.URL.Path) {
			if r.Method != "GET" && r.Method != "HEAD" {
				problem(w, 405, "método inválido")
				return
			}
			name := strings.TrimPrefix(r.URL.Path, "/")
			if name == "" {
				name = "index.html"
			}
			root, err := os.OpenRoot(dist)
			if err != nil {
				http.Error(w, "Execute npm run build:web", http.StatusServiceUnavailable)
				return
			}
			defer root.Close()
			f, err := root.Open(filepath.FromSlash(name))
			if err != nil {
				http.NotFound(w, r)
				return
			}
			defer f.Close()
			http.ServeContent(w, r, name, time.Time{}, f)
			return
		}
		if err := init(); err != nil {
			problem(w, 503, "Não foi possível abrir o perfil do Ciel")
			return
		}
		h.api(w, r)
	})
	var active sync.WaitGroup
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		active.Add(1)
		defer active.Done()
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if origin := r.Header.Get("Origin"); r.Host != host || origin != "" && origin != "http://"+host || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			problem(w, 403, "origem inválida")
			return
		}
		mux.ServeHTTP(w, r)
	})
	return handler, func() {
		active.Wait()
		if h.db != nil {
			h.close()
		}
	}
}

type input struct{ ChatID, CWD, Text, Mode, Provider, ModelID, Decision, ID string }

func (h *hub) api(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	method := "GET"
	switch path {
	case "/chat", "/mode", "/model", "/approve", "/abort":
		method = "POST"
	case "/chats":
		if r.Method == "POST" {
			method = "POST"
		}
	case "/events", "/pending", "/functions", "/models", "/history":
	default:
		problem(w, 404, "rota desconhecida")
		return
	}
	if r.Method != method {
		problem(w, 405, "método inválido")
		return
	}
	var in input
	if method == "POST" {
		content, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		decoder.DisallowUnknownFields()
		var body *input
		if content != "application/json" || decoder.Decode(&body) != nil || body == nil || decoder.Decode(&struct{}{}) != io.EOF {
			problem(w, 400, "esperado objeto JSON")
			return
		}
		in = *body
	} else {
		in.ChatID = r.URL.Query().Get("chat")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if path == "/chats" {
		if method == "GET" {
			items, err := h.list(ctx)
			if err != nil {
				problem(w, 500, "falha ao listar conversas")
				return
			}
			respond(w, 200, object{"defaultCwd": h.project.CWD, "chats": items})
			return
		}
		if in.CWD == "" {
			in.CWD = h.project.CWD
		}
		cwd, err := filepath.EvalSymlinks(in.CWD)
		if err != nil || !filepath.IsAbs(cwd) {
			problem(w, 400, "use uma pasta absoluta existente")
			return
		}
		if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
			problem(w, 400, "pasta inválida")
			return
		}
		id := uuid()
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, err = h.db.ExecContext(ctx, `INSERT INTO chats(id,cwd,session,created,updated,saved) VALUES(?,?,?,?,?,0)`, id, cwd, uuid(), now, now); err != nil {
			problem(w, 500, "falha ao criar conversa")
			return
		}
		respond(w, 200, object{"chatId": id})
		return
	}
	if !validID.MatchString(in.ChatID) {
		problem(w, 400, "chat inválido")
		return
	}
	c, err := h.lookup(ctx, in.ChatID)
	if err != nil {
		problem(w, 404, "conversa não encontrada")
		return
	}
	switch path {
	case "/events":
		c.observe(h.ctx, w, r)
		return
	case "/pending", "/approve", "/abort":
		c.control(w, path, in)
		return
	case "/chat":
		if strings.TrimSpace(in.Text) == "" {
			problem(w, 400, "mensagem vazia")
			return
		}
	case "/mode":
		if !slices.Contains([]string{"analise", "plan", "build"}, in.Mode) {
			problem(w, 400, "modo inválido")
			return
		}
	case "/model":
		if in.Provider == "" || in.ModelID == "" {
			problem(w, 400, "modelo inválido")
			return
		}
	}
	c.op.Lock()
	defer c.release()
	if c.busy && method == "POST" {
		problem(w, 409, "conversa ocupada")
		return
	}
	state, err := h.connect(ctx, c)
	if err != nil {
		problem(w, 503, "runtime indisponível")
		return
	}
	switch path {
	case "/chat":
		model := ""
		if state.Model != nil {
			model = state.Model.Provider + "/" + state.Model.ID
		}
		h.run(c, w, r, in.Text, model)
		return
	case "/models", "/functions":
		info, err := c.client.WebState(ctx)
		if err != nil {
			problem(w, 503, "falha ao consultar sessão")
			return
		}
		if path == "/models" {
			respond(w, 200, object{"current": state.Model, "models": info.Models, "mode": info.Mode})
			return
		}
		respond(w, 200, object{"tools": info.Tools})
		return
	case "/history":
		data, err := c.client.Messages(ctx)
		if err != nil {
			problem(w, 503, "histórico indisponível")
			return
		}
		respond(w, 200, object{"chatId": c.id, "sessionId": c.sid, "lost": c.lost, "persisted": c.revision != nil, "rows": transcript(data)})
		return
	case "/model":
		err = c.client.SetModel(ctx, in.Provider, in.ModelID)
		if err != nil {
			problem(w, 404, "modelo indisponível")
			return
		}
	}
	// A model selection alone is a setup entry. Materialize a new session
	// with its existing mode so a restart retains the selection.
	if path == "/mode" || path == "/model" && c.revision == nil {
		mode := in.Mode
		if path == "/model" {
			mode = c.mode
			if mode == "" {
				mode = "build"
			}
		}
		// The HTTP contract calls the read-only mode "analise".
		if mode == "analise" {
			mode = "ask"
		}
		_, err = c.client.RequestCielMode(ctx, mode)
	}
	if err != nil || h.save(c, "") != nil {
		problem(w, 500, "falha ao salvar preferência")
		return
	}
	if path == "/mode" {
		respond(w, 200, object{"mode": in.Mode})
	} else {
		respond(w, 200, object{"model": object{"provider": in.Provider, "id": in.ModelID}})
	}
}
