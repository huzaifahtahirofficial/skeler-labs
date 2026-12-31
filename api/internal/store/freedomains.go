package store

import "strings"

// freeMailDomains lists public webmail providers. Enrolling one as an
// organization domain would attribute every unrelated account on it.
var freeMailDomains = map[string]bool{
	"gmail.com":      true,
	"googlemail.com": true,
	"yahoo.com":      true,
	"yahoo.co.uk":    true,
	"yahoo.co.in":    true,
	"yahoo.com.au":   true,
	"ymail.com":      true,
	"rocketmail.com": true,
	"outlook.com":    true,
	"hotmail.com":    true,
	"hotmail.co.uk":  true,
	"live.com":       true,
	"msn.com":        true,
	"icloud.com":     true,
	"me.com":         true,
	"mac.com":        true,
	"proton.me":      true,
	"protonmail.com": true,
	"pm.me":          true,
	"aol.com":        true,
	"zoho.com":       true,
	"gmx.com":        true,
	"gmx.net":        true,
	"mail.com":       true,
	"yandex.com":     true,
	"yandex.ru":      true,
	"tutanota.com":   true,
	"tuta.com":       true,
	"fastmail.com":   true,
	"qq.com":         true,
	"163.com":        true,
	"126.com":        true,
	"naver.com":      true,
	"rediffmail.com": true,
}

// IsFreeMailDomain reports whether a domain is a public webmail provider and
// therefore cannot be used to attribute accounts to an organization.
func IsFreeMailDomain(domain string) bool {
	return freeMailDomains[strings.ToLower(strings.TrimSpace(domain))]
}
