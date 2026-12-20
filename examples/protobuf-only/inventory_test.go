package fixture

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	pb "example.com/shop/libs/generated/protobuf/inventory-rpc-go/generated/shop/inventory/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

type inventory struct {
	pb.UnimplementedInventoryServiceServer
	sync.Mutex
	stock    int32
	reserved []*pb.ReserveStockRequest
}

func (i *inventory) ReserveStock(_ context.Context, request *pb.ReserveStockRequest) (*pb.ReserveStockResponse, error) {
	i.Lock()
	defer i.Unlock()
	quantity := request.GetQuantity()
	if quantity <= 0 {
		return nil, status.Error(codes.InvalidArgument, "quantity must be positive")
	}
	if request.GetSku() != "SKU-42" || quantity > i.stock {
		return nil, status.Error(codes.FailedPrecondition, "insufficient inventory")
	}
	i.stock -= quantity
	i.reserved = append(i.reserved, request)
	reservation := strings.Replace(request.GetOrderId(), "ORD-", "RES-", 1)
	return &pb.ReserveStockResponse{ReservationId: reservation, RemainingQuantity: i.stock}, nil
}

func startInventory(t *testing.T, handler *inventory) string {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterInventoryServiceServer(server, handler)
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		if err := <-done; err != nil && err != grpc.ErrServerStopped {
			t.Error(err)
		}
	})
	return listener.Addr().String()
}

func TestGeneratedInventoryRPC(t *testing.T) {
	clients := []string{"Go"}
	classpath := os.Getenv("INVENTORY_JAVA_CLASSPATH")
	if classpath != "" {
		clients = append(clients, "Java")
	}
	for _, client := range clients {
		for _, c := range []struct {
			label, id    string
			quantity     int32
			code         codes.Code
			java         string
			stock        int32
			reservations int
		}{
			{"EC01", "ORD-1001", 2, codes.OK, "OK RES-1001 3", 3, 1},
			{"EC01-other-id", "ORD-2001", 2, codes.OK, "OK RES-2001 3", 3, 1},
			{"EC02", "ORD-1002", 6, codes.FailedPrecondition, "FAILED_PRECONDITION", 5, 0},
			{"EC03", "ORD-1003", 0, codes.InvalidArgument, "INVALID_ARGUMENT", 5, 0},
			{"EC03-negative", "ORD-1003", -1, codes.InvalidArgument, "INVALID_ARGUMENT", 5, 0},
		} {
			t.Run(client+"/"+c.label, func(t *testing.T) {
				handler := &inventory{stock: 5}
				address := startInventory(t, handler)
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				if client == "Java" {
					call := exec.CommandContext(ctx, "java", "-cp", classpath, "InventoryClient", address, c.id, "SKU-42", strconv.Itoa(int(c.quantity)))
					output, err := call.Output()
					if failed, ok := err.(*exec.ExitError); ok {
						t.Logf("Java stderr: %s", failed.Stderr)
					}
					if err != nil || strings.TrimSpace(string(output)) != c.java {
						t.Fatalf("Java RPC got %s (%v), expected %s", output, err, c.java)
					}
				} else {
					connection, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()))
					if err != nil {
						t.Fatal(err)
					}
					defer connection.Close()
					reply, err := pb.NewInventoryServiceClient(connection).ReserveStock(ctx, &pb.ReserveStockRequest{OrderId: c.id, Sku: "SKU-42", Quantity: c.quantity})
					if status.Code(err) != c.code {
						t.Fatalf("Go RPC got %v, expected %s", err, c.code)
					}
					if err == nil {
						actual := fmt.Sprintf("OK %s %d", reply.GetReservationId(), reply.GetRemainingQuantity())
						if actual != c.java {
							t.Fatalf("Go RPC got %q, expected %q", actual, c.java)
						}
					}
				}
				handler.Lock()
				defer handler.Unlock()
				if handler.stock != c.stock || len(handler.reserved) != c.reservations {
					t.Fatalf("inventory got %d units and %d reservations", handler.stock, len(handler.reserved))
				}
				if c.reservations == 1 {
					record := handler.reserved[0]
					if record.GetOrderId() != c.id || record.GetSku() != "SKU-42" || record.GetQuantity() != c.quantity {
						t.Fatalf("reservation does not match request: %v", record)
					}
				}
			})
		}
	}
}
