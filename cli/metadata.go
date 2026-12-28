package main

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
)

var (
	metadataKey   = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9._-]{0,47}$`)
	sensitiveKey  = regexp.MustCompile(`(?i)^(prototype|constructor)$|password|passwd|secret|token|credential|authorization|cookie|api[_.-]?key|private[_.-]?key|signature`)
	sensitiveText = regexp.MustCompile(`(?i)bearer[\s\v\p{Z}\x{feff}]+[^\s\v\p{Z}\x{feff}]+|https?://[^/\s\v\p{Z}\x{feff}]+@|[?&](x-goog-|x-amz-|token=|signature=)`)
)

func validMetadata(v any) bool {
	return asObject(v) != nil && len(jsonBytes(v)) <= 3072 && safeMetadata(v, 1)
}

func safeMetadata(v any, depth int) bool {
	switch t := v.(type) {
	case nil, bool:
		return true
	case json.Number:
		_, err := t.Float64()
		return err == nil
	case string:
		return strings.IndexFunc(t, unicode.IsControl) < 0 && !sensitiveText.MatchString(t) && !containsSecret(t)
	case []any:
		if depth > 4 || len(t) > 32 {
			return false
		}
		for _, item := range t {
			if !safeMetadata(item, depth+1) {
				return false
			}
		}
		return true
	default:
		m := asObject(t)
		if depth > 4 || m == nil || len(m) > 32 {
			return false
		}
		for key, val := range m {
			if !metadataKey.MatchString(key) || sensitiveKey.MatchString(key) || containsSecret(key) || !safeMetadata(val, depth+1) {
				return false
			}
		}
		return true
	}
}
