package checkout_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	inventory "example.com/shop/apps/inventory-service"
	order "example.com/shop/apps/order-service"
	pb "example.com/shop/libs/generated/protobuf/inventory-rpc-go/generated/shop/inventory/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

func startInventory(t *testing.T, handler *inventory.Service) string {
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

func client(t *testing.T, address string) pb.InventoryServiceClient {
	t.Helper()
	conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return pb.NewInventoryServiceClient(conn)
}

const sku = "SKU-42"
const initialStock int32 = 5

type scenario struct {
	name, orderID, reservationID string
	quantity                     int32
	code                         codes.Code
	stock                        int32
	count                        int
}

var scenarios = []scenario{
	{"EC01", "ORD-1001", "RES-1001", 2, codes.OK, 3, 1},
	{"EC01-other-id", "ORD-2001", "RES-2099", 2, codes.OK, 3, 1},
	{"EC02", "ORD-1002", "", 6, codes.FailedPrecondition, 5, 0},
	{"EC03", "ORD-1003", "", 0, codes.InvalidArgument, 5, 0},
	{"EC03-negative", "ORD-1003", "", -1, codes.InvalidArgument, 5, 0},
}

func window(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func java(t *testing.T, ctx context.Context, project, main string, args ...string) string {
	t.Helper()
	build := filepath.Join("..", "dist", project)
	deps, err := os.ReadFile(filepath.Join(build, "dependencies"))
	if err != nil {
		t.Fatal(err)
	}
	cp := filepath.Join(build, "classes") + string(os.PathListSeparator) + strings.TrimSpace(string(deps))
	call := exec.CommandContext(ctx, "java", append([]string{"-cp", cp, main}, args...)...)
	stdout, err := call.Output()
	if failed, ok := err.(*exec.ExitError); ok {
		t.Logf("Java stderr: %s", failed.Stderr)
	}
	if err != nil {
		t.Fatalf("%s failed: %v", main, err)
	}
	return strings.TrimSpace(string(stdout))
}

func checkReservations(t *testing.T, c scenario, handler *inventory.Service) int {
	t.Helper()
	stock, reservations := handler.Snapshot()
	if stock != c.stock || len(reservations) != c.count {
		t.Fatalf("stock=%d reservations=%d, want %d and %d", stock, len(reservations), c.stock, c.count)
	}
	if c.count == 1 {
		want := inventory.Reservation{
			OrderID: c.orderID, ReservationID: c.reservationID, SKU: sku, Quantity: c.quantity,
		}
		if reservations[0] != want {
			t.Fatalf("reservation=%+v, want %+v", reservations[0], want)
		}
	}
	return len(reservations)
}

func statusName(code codes.Code) string {
	switch code {
	case codes.OK:
		return "OK"
	case codes.FailedPrecondition:
		return "FAILED_PRECONDITION"
	case codes.InvalidArgument:
		return "INVALID_ARGUMENT"
	default:
		return code.String()
	}
}

func TestInventoryRPC(t *testing.T) {
	for _, language := range []string{"Go", "Java"} {
		for _, c := range scenarios {
			t.Run(language+"/"+c.name, func(t *testing.T) {
				handler := inventory.NewService(initialStock, c.reservationID)
				address := startInventory(t, handler)
				ctx := window(t)
				want := statusName(c.code)
				if c.count == 1 {
					want = fmt.Sprintf("OK %s %d", c.reservationID, c.stock)
				}

				var outcome string
				if language == "Go" {
					reply, err := client(t, address).ReserveStock(ctx, &pb.ReserveStockRequest{
						OrderId: c.orderID, Sku: sku, Quantity: c.quantity,
					})
					outcome = statusName(status.Code(err))
					if err == nil {
						outcome = fmt.Sprintf("OK %s %d", reply.GetReservationId(), reply.GetRemainingQuantity())
					}
				} else {
					outcome = java(t, ctx, "inventory-client-java", "InventoryClient",
						address, c.orderID, sku, strconv.Itoa(int(c.quantity)))
				}
				if outcome != want {
					t.Fatalf("RPC outcome=%q, want %q", outcome, want)
				}
				count := checkReservations(t, c, handler)
				stock, _ := handler.Snapshot()
				t.Logf("inventory evidence %s %s %s stock=%d→%d reservations=%d",
					language, c.name, outcome, initialStock, stock, count)
			})
		}
	}
}

type shipment struct {
	OrderID       string `json:"orderId"`
	ReservationID string `json:"reservationId"`
	SKU           string `json:"sku"`
	Quantity      int32  `json:"quantity"`
}

type orderEvent struct {
	shipment
	Note string `json:"note"`
}

func readRecords[T any](t *testing.T, filename string) []T {
	t.Helper()
	file, err := os.Open(filename)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	decoder := json.NewDecoder(file)
	records := []T{}
	for {
		var record T
		if err := decoder.Decode(&record); err == io.EOF {
			return records
		} else if err != nil {
			t.Fatal(err)
		}
		records = append(records, record)
	}
}

func TestCheckout(t *testing.T) {
	const note = "請勿折疊"
	for _, c := range scenarios {
		t.Run(c.name, func(t *testing.T) {
			handler := inventory.NewService(initialStock, c.reservationID)
			dir := t.TempDir()
			eventFile := filepath.Join(dir, "events.jsonl")
			shipmentFile := filepath.Join(dir, "shipments.jsonl")
			events, err := os.Create(eventFile)
			if err != nil {
				t.Fatal(err)
			}
			defer events.Close()
			publisher := &order.JSONLPublisher{Encoder: json.NewEncoder(events)}
			service := &order.Service{Inventory: client(t, startInventory(t, handler)), Publisher: publisher}

			ctx := window(t)
			checkoutErr := service.PlaceOrder(ctx, c.orderID, sku, c.quantity, note)
			if err := events.Close(); err != nil {
				t.Fatal(err)
			}
			java(t, ctx, "fulfillment-service", "Fulfillment", eventFile, shipmentFile)

			if status.Code(checkoutErr) != c.code {
				t.Fatalf("checkout outcome=%v, want %s", checkoutErr, c.code)
			}
			reservations := checkReservations(t, c, handler)
			orders := service.Orders
			emitted := readRecords[orderEvent](t, eventFile)
			shipments := readRecords[shipment](t, shipmentFile)
			if len(orders) != c.count || publisher.Published != c.count || len(emitted) != c.count || len(shipments) != c.count {
				t.Fatalf("orders=%d publications=%d events=%d shipments=%d, want %d each",
					len(orders), publisher.Published, len(emitted), len(shipments), c.count)
			}

			if c.count == 1 {
				want := shipment{c.orderID, c.reservationID, sku, c.quantity}
				saved := orders[0]
				actualOrder := shipment{saved.OrderId, saved.ReservationId, saved.Sku, int32(saved.Quantity)}
				if actualOrder != want || saved.Note == nil || *saved.Note != note ||
					emitted[0] != (orderEvent{want, note}) || shipments[0] != want {
					t.Fatalf("order=%+v event=%+v shipment=%+v, want %+v and note %q",
						saved, emitted[0], shipments[0], want, note)
				}
			}
			stock, _ := handler.Snapshot()
			t.Logf("checkout evidence %s %s stock=%d→%d reservations=%d orders=%d events=%d shipments=%d",
				c.name, statusName(status.Code(checkoutErr)), initialStock, stock, reservations, len(orders), len(emitted), len(shipments))
		})
	}
}
