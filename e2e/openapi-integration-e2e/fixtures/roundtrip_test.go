package roundtrip

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	client "example.com/openapi-fixture/libs/generated/go/auth-client/generated"
	server "example.com/openapi-fixture/libs/generated/go/auth-server/generated"
)

type exchangeServer struct {
	received chan string
}

func (s exchangeServer) Exchange(_ context.Context, request server.ExchangeRequestObject) (server.ExchangeResponseObject, error) {
	if request.Body == nil {
		s.received <- ""
		return server.Exchange400TextResponse("invalid token"), nil
	}
	s.received <- request.Body.Token
	if request.Body.Token != "test-token" {
		return server.Exchange400TextResponse("invalid token"), nil
	}
	return server.Exchange200JSONResponse{Jwt: "test-jwt"}, nil
}

func TestGeneratedHTTPRoundTrip(t *testing.T) {
	received := make(chan string, 2)
	router := server.Handler(server.NewStrictHandler(exchangeServer{received}, nil))
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/tokens/exchange" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		router.ServeHTTP(w, r)
	}))
	t.Cleanup(endpoint.Close)
	api, err := client.NewClientWithResponses(endpoint.URL)
	if err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []struct {
		name   string
		token  string
		status int
	}{
		{"decodes_success", "test-token", http.StatusOK},
		{"returns_handler_error", "rejected-token", http.StatusBadRequest},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			result, err := api.ExchangeWithResponse(t.Context(), client.ExchangeJSONRequestBody{Token: scenario.token})
			if err != nil {
				t.Fatal(err)
			}
			if result.StatusCode() != scenario.status {
				t.Fatalf("HTTP %d, expected %d, body %s", result.StatusCode(), scenario.status, result.Body)
			}
			select {
			case token := <-received:
				if token != scenario.token {
					t.Fatalf("handler received token %q, expected %q", token, scenario.token)
				}
			default:
				t.Fatal("Strict Server handler did not receive the request")
			}
			if scenario.status == http.StatusOK {
				if result.JSON200 == nil || result.JSON200.Jwt != "test-jwt" {
					t.Fatalf("expected decoded JWT, got %v", result.JSON200)
				}
			} else if string(result.Body) != "invalid token" {
				t.Fatalf("expected the handler's error body, got %q", result.Body)
			}
		})
	}
}
