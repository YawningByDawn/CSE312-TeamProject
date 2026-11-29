package websocket

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/YawningByDawn/CSE312-TeamProject/app/token"
	"github.com/gofiber/fiber/v3"
	"github.com/golang-jwt/jwt/v5"
)

// The socket admits only a logged-in player: no cookie, a bad token, an expired one or the old guest key are refused
// before the upgrade; a valid RS256 token passes the check (and then fails only for not being an upgrade).
func TestTheSocketAdmitsOnlyAValidLogin(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	pub, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	path := filepath.Join(t.TempDir(), "public.pem")
	os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pub}), 0o600)
	t.Setenv("PUBLIC_KEY", path)
	token.LoadPublicKey()
	sign := func(exp time.Time) string {
		s, _ := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.RegisteredClaims{Subject: "ann", ExpiresAt: jwt.NewNumericDate(exp)}).SignedString(key)
		return s
	}
	app := fiber.New()
	Setup(app)
	try := func(query, cookie string) int {
		req := httptest.NewRequest("GET", "http://grove.test/ws"+query, nil)
		req.Header.Set("Origin", "http://grove.test")
		if cookie != "" {
			req.Header.Set("Cookie", "authToken="+cookie)
		}
		resp, err := app.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode
	}
	for name, code := range map[string]int{
		"no login":  try("", ""),
		"guest key": try("?guest=0123456789abcdef0123456789abcdef", ""),
		"bad token": try("", "x.y.z"),
		"expired":   try("", sign(time.Now().Add(-time.Minute))),
	} {
		if code != fiber.StatusUnauthorized {
			t.Errorf("%s: %d, want 401", name, code)
		}
	}
	if code := try("", sign(time.Now().Add(time.Hour))); code != fiber.StatusUpgradeRequired { // control: a valid login passes
		t.Errorf("valid login: %d, want 426", code)
	}
}
