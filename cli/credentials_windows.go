package main

import (
	"errors"

	"github.com/danieljoos/wincred"
)

func credentialHelper() string { return "Windows Credential Manager" }

// Reading a nonexistent, random target tests access to the logon session
// without enumerating other credentials or writing a token.
func hasCredentialHelper(_ string) bool {
	_, err := wincred.GetGenericCredential("OpenSwarm/probe-" + newID())
	return errors.Is(err, wincred.ErrElementNotFound)
}

func (c *client) deviceCredential(action, user, token string) (string, error) {
	target := "OpenSwarm/" + user
	fail := errors.New("Windows Credential Manager unavailable. Sign in to your normal Windows account and retry.")
	switch action {
	case "store":
		cred := wincred.NewGenericCredential(target)
		cred.UserName = user
		cred.CredentialBlob = []byte(token)
		cred.Persist = wincred.PersistLocalMachine
		if err := cred.Write(); err != nil {
			return "", fail
		}
	case "get":
		cred, err := wincred.GetGenericCredential(target)
		if errors.Is(err, wincred.ErrElementNotFound) {
			return "", nil
		}
		if err != nil || cred.UserName != user || !validToken(string(cred.CredentialBlob)) {
			return "", fail
		}
		return string(cred.CredentialBlob), nil
	case "erase":
		if err := wincred.NewGenericCredential(target).Delete(); err != nil && !errors.Is(err, wincred.ErrElementNotFound) {
			return "", fail
		}
	default:
		return "", errors.New("Invalid credential operation")
	}
	return "", nil
}
