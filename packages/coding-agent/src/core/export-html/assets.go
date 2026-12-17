// Package exporthtml embeds the session viewer assets shared with the standalone Go digest.
package exporthtml

import _ "embed"

//go:embed template.css
var CSS string

//go:embed sidebar.js
var Sidebar string
