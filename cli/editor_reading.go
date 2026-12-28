package main

import (
	"errors"
	"html"
	"net/http"
	"regexp"
	"strings"
)

const essayURL = "https://paulgraham.com/useful.html"
const essayDigest = "f48df4fe4374c84be27bcd8bf0689759e42ba053aa78ce4c23f99d0370ab7959"

// Fetch the writing reference separately from the authenticated mission API.
// No credentials, reservation ID, redirects, cookies or downloaded scripts.
func readEssay(reservation string) (object, error) {
	res, err := directHTTP.Get(essayURL)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("Writing reference unavailable. Retry or release the journal reservation.")
	}
	page, err := bounded(res.Body, 64<<10)
	if err != nil {
		return nil, err
	}
	return essayReading(string(page), reservation, essayDigest)
}

// Pin just the article and notes. The host adds dynamic navigation, scripts
// and timestamps. Its Windows-1252 text uses a single non-ASCII character.
func essayReading(page, reservation, expected string) (object, error) {
	start := strings.Index(page, "February 2020")
	changed := errors.New("Writing reference changed. Release the journal reservation and check the essay version.")
	if start < 0 {
		return nil, changed
	}
	article, _, ok := strings.Cut(page[start:], "</font>")
	if !ok {
		return nil, changed
	}
	tags := regexp.MustCompile(`<[^>]+>`)
	var paragraphs []string
	for _, line := range strings.Split(strings.ReplaceAll(article, "\x97", "—"), "<br />") {
		plain := html.UnescapeString(tags.ReplaceAllString(line, ""))
		if text := strings.Join(strings.Fields(plain), " "); text != "" {
			paragraphs = append(paragraphs, text)
		}
	}
	text := strings.Join(paragraphs, "\n\n")
	sum := digest([]byte(text))
	if sum != expected {
		return nil, changed
	}
	return object{
		"author":  "Paul Graham",
		"essay":   text,
		"reading": digest([]byte(reservation + "\n" + sum)),
		"source":  essayURL,
		"title":   "How to Write Usefully",
	}, nil
}
