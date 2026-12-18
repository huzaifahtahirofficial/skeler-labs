// Package migrations embeds the SQL migration files so the API can apply them
// at startup without shipping a separate migration binary to production.
package migrations

import "embed"

// FS holds every .sql migration in this directory.
//
//go:embed *.sql
var FS embed.FS
