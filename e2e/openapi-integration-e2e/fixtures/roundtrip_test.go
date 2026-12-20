package roundtrip

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	client "example.com/openapi-fixture/libs/generated/go/shipping-client/generated"
	server "example.com/openapi-fixture/libs/generated/go/shipping-server/generated"
)

type quoteServer struct {
	received chan string
}

func (s quoteServer) Quote(_ context.Context, request server.QuoteRequestObject) (server.QuoteResponseObject, error) {
	if request.Body == nil {
		s.received <- ""
		return server.Quote400TextResponse("invalid postal code"), nil
	}
	s.received <- request.Body.PostalCode
	if request.Body.PostalCode != "02108" {
		return server.Quote400TextResponse("invalid postal code"), nil
	}
	return server.Quote200JSONResponse{PriceCents: 499}, nil
}

func TestGeneratedHTTPRoundTrip(t *testing.T) {
	received := make(chan string, 2)
	router := server.Handler(server.NewStrictHandler(quoteServer{received}, nil))
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/shipping/quotes" {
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
		name       string
		postalCode string
		status     int
	}{
		{"decodes_success", "02108", http.StatusOK},
		{"returns_handler_error", "invalid", http.StatusBadRequest},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			result, err := api.QuoteWithResponse(t.Context(), client.QuoteJSONRequestBody{PostalCode: scenario.postalCode})
			if err != nil {
				t.Fatal(err)
			}
			if result.StatusCode() != scenario.status {
				t.Fatalf("HTTP %d, expected %d, body %s", result.StatusCode(), scenario.status, result.Body)
			}
			select {
			case postalCode := <-received:
				if postalCode != scenario.postalCode {
					t.Fatalf("handler received postal code %q, expected %q", postalCode, scenario.postalCode)
				}
			default:
				t.Fatal("Strict Server handler did not receive the request")
			}
			if scenario.status == http.StatusOK {
				if result.JSON200 == nil || result.JSON200.PriceCents != 499 {
					t.Fatalf("expected a shipping quote of 499 cents, got %v", result.JSON200)
				}
			} else if string(result.Body) != "invalid postal code" {
				t.Fatalf("expected the handler's error body, got %q", result.Body)
			}
		})
	}
}
