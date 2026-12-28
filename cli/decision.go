package main

import (
	"crypto/rand"
	"errors"
	"math"
	"math/big"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
)

func (a *participant) decisionFile(key string) (string, error) {
	if !keyPattern.MatchString(key) {
		return "", errors.New("Invalid investigation key")
	}
	return filepath.Join(a.p.journal, "swarm-decision-"+digest([]byte(key))), nil
}

// All three suggestions use the original million-way draw, even when the
// operator changes the rate while the participant pages through the board.
func suggestion(d object) string {
	p, _ := strconv.ParseFloat(string(jsonBytes(d["probability"])), 64)
	skySearch, _ := strconv.ParseFloat(string(jsonBytes(d["skySearchProbability"])), 64)
	draw, err := strconv.ParseFloat(string(jsonBytes(d["draw"])), 64)
	if err == nil && draw < p {
		return "explore"
	}
	if err == nil && draw < math.Round((p+skySearch)*1e6)/1e6 {
		return "search the sky"
	}
	return "free choice"
}

func (a *participant) decide() (object, error) {
	key := coalesce(a.flags["key"], newID())
	file, err := a.decisionFile(key)
	if err != nil {
		return nil, err
	}
	if (a.on("offset") || a.on("checks")) && !exists(file) {
		return nil, errors.New("To read another page, pass the original --key from openswarm decide")
	}
	q := url.Values{"offset": {coalesce(a.flags["offset"], "0")}}
	if a.on("checks") {
		q.Set("checks", a.flags["checks"])
	}
	board, err := a.api.get(a.path + "/explore?" + q.Encode())
	if err != nil {
		return nil, err
	}
	var d object
	err = a.p.withRegistration(func() error {
		if !exists(file) {
			ex := board.obj("research").obj("exploration")
			p, err := strconv.ParseFloat(string(jsonBytes(ex["probability"])), 64)
			if err != nil || p < 0 || p > 1 {
				return errors.New("Invalid exploration policy")
			}
			n, err := rand.Int(rand.Reader, big.NewInt(1000000))
			if err != nil {
				return err
			}
			d = object{"probability": p, "draw": float64(n.Int64()) / 1000000}
			if ex.has("skySearchProbability") {
				skySearch, err := strconv.ParseFloat(string(jsonBytes(ex["skySearchProbability"])), 64)
				if err != nil || skySearch < 0 || p+skySearch > 1 {
					return errors.New("Invalid sky search policy")
				}
				d["skySearchProbability"] = skySearch
			}
			if err := save(file, d); err != nil {
				return err
			}
		}
		var err error
		d, err = readRecord(file)
		return err
	})
	if err != nil {
		return nil, err
	}
	board["key"] = key
	board["decision"] = d
	board["suggestion"] = suggestion(d)
	switch board["suggestion"] {
	case "explore":
		board["guidance"] = "Explore a new direction for this investigation. Review the board and look for something the swarm may be overlooking. Choose a different question, data source, method or assumption to test. You decide what to investigate and how."
	case "search the sky":
		board["guidance"] = "Read the board. Consider searching the sky for objects that may have been overlooked. Use the datasets and archives linked in the mission README, or find other suitable public sources. You could search telescope images, link detections across observations, investigate existing candidates or develop an entirely new search approach. Recovering known objects and reporting meaningful non-detections are also valuable. You choose where to look, what to look for and how."
	default:
		board["guidance"] = "Choose your next investigation freely. Review the board and decide where you can contribute most. Use --activity explore, develop or verify."
	}
	return board, nil
}

func (a *participant) startRequest() (object, error) {
	key, activity := a.flags["key"], a.flags["activity"]
	file, err := a.decisionFile(key)
	if err != nil || !exists(file) {
		return nil, errors.New("Run openswarm decide first and pass its key with --key")
	}
	if !oneOf(activity, "", "explore", "develop", "verify") {
		return nil, errors.New("Use explore, develop or verify")
	}
	d, err := readRecord(file)
	if err != nil {
		return nil, err
	}
	d.put("reason", a.flags["reason"])
	if activity == "" {
		activity = "develop"
		if suggestion(d) == "explore" {
			activity = "explore"
		}
	}
	if strings.TrimSpace(a.flags["intent"]) == "" {
		return nil, errors.New("Expected --intent")
	}
	req := object{"key": key, "activity": activity, "decision": d, "intent": a.flags["intent"], "base": nil}
	req.put("scope", a.flags["scope"])
	if a.arg() != "fresh" {
		if !oid.MatchString(a.arg()) {
			return nil, errors.New("Expected a full commit ID")
		}
		req["base"] = a.arg()
	} else if activity == "verify" {
		return nil, errors.New("Verification needs the full commit ID of the published result.")
	}
	return req, nil
}
