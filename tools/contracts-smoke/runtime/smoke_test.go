package smoke

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"reflect"
	"testing"
	"time"

	"example.com/contracts-smoke/events"
	inventory "example.com/contracts-smoke/generated/shop/inventory/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

func compareJSON(t *testing.T, actual []byte, expected string) {
	t.Helper()
	var actualValue, expectedValue any
	if err := json.Unmarshal(actual, &actualValue); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(expected), &expectedValue); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(actualValue, expectedValue) {
		t.Fatalf("unexpected JSON\n got: %s\nwant: %s", actual, expected)
	}
}

func TestEventModelInterop(t *testing.T) {
	for _, scenario := range []struct {
		name, note, noteJSON string
	}{
		{name: "Unicode", note: "請勿折疊", noteJSON: `,"note":"請勿折疊"`},
		{name: "Optional omitted"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			event := events.OrderCreated{
				OrderId: "ORD-1001", Quantity: 2, Note: scenario.note,
				Items: []events.Item{{Sku: "SKU-42"}},
			}
			input, err := json.Marshal(event)
			if err != nil {
				t.Fatal(err)
			}
			const payload = `","quantity":2,"items":[{"sku":"SKU-42"}]`
			compareJSON(t, input, `{"orderId":"ORD-1001`+payload+scenario.noteJSON+"}")
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			java := exec.CommandContext(ctx, "java", "-cp", os.Getenv("SMOKE_CLASSPATH"), "Exercise")
			java.Stdin = bytes.NewReader(input)
			output, err := java.Output()
			if err != nil {
				if failure, ok := err.(*exec.ExitError); ok {
					t.Log(string(failure.Stderr))
				}
				t.Fatal(err)
			}
			compareJSON(t, output, `{"orderId":"ORD-1002`+payload+scenario.noteJSON+"}")
			var decoded events.OrderCreated
			if err := json.Unmarshal(output, &decoded); err != nil {
				t.Fatal(err)
			}
			event.OrderId = "ORD-1002"
			if !reflect.DeepEqual(decoded, event) {
				t.Fatalf("Go decoded %+v, want %+v", decoded, event)
			}
		})
	}
}

type inventoryServer struct {
	inventory.UnimplementedInventoryServiceServer
}

func (inventoryServer) ReserveStock(_ context.Context, req *inventory.ReserveStockRequest) (*inventory.ReserveStockResponse, error) {
	return &inventory.ReserveStockResponse{RemainingQuantity: 5 - req.GetQuantity().GetUnits()}, nil
}

func TestRPC(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	rpc := grpc.NewServer()
	inventory.RegisterInventoryServiceServer(rpc, inventoryServer{})
	done := make(chan error, 1)
	go func() { done <- rpc.Serve(listener) }()
	defer func() {
		rpc.Stop()
		if err := <-done; err != nil && err != grpc.ErrServerStopped {
			t.Error(err)
		}
	}()
	conn, err := grpc.NewClient(listener.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	req := &inventory.ReserveStockRequest{Quantity: &inventory.Quantity{Units: 2}}
	response, err := inventory.NewInventoryServiceClient(conn).ReserveStock(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if response.GetRemainingQuantity() != 3 {
		t.Fatalf("Go client returned %+v", response)
	}
	java := exec.CommandContext(ctx, "java", "-cp", os.Getenv("SMOKE_CLASSPATH"), "Exercise", listener.Addr().String())
	if out, err := java.CombinedOutput(); err != nil {
		t.Fatalf("Java RPC: %v\n%s", err, out)
	}
}
