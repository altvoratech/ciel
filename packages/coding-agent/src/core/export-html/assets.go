// Package exporthtml embeds the session viewer assets shared with the standalone Go digest.
package exporthtml

import _ "embed"

//go:embed template.html
var Template string

//go:embed template.css
var CSS string

//go:embed sidebar.js
var Sidebar string

//go:embed template.js
var Script string

//go:embed digest.js
var Digest string

//go:embed vendor/marked.min.js
var Marked string

//go:embed vendor/marked-cjk-friendly.min.js
var MarkedCJK string

//go:embed vendor/highlight.min.js
var Highlight string
