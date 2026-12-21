package inventory

import (
	"context"
	"sync"

	pb "example.com/shop/libs/generated/protobuf/inventory-rpc-go/generated/shop/inventory/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type Reservation struct {
	OrderID, ReservationID, SKU string
	Quantity                    int32
}

type Service struct {
	pb.UnimplementedInventoryServiceServer
	mu            sync.Mutex
	stock         int32
	reservationID string
	reservations  []Reservation
}

func NewService(stock int32, reservationID string) *Service {
	return &Service{stock: stock, reservationID: reservationID}
}

func (s *Service) ReserveStock(_ context.Context, request *pb.ReserveStockRequest) (*pb.ReserveStockResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	quantity := request.GetQuantity()
	if quantity <= 0 {
		return nil, status.Error(codes.InvalidArgument, "quantity must be positive")
	}
	if request.GetSku() != "SKU-42" || quantity > s.stock {
		return nil, status.Error(codes.FailedPrecondition, "insufficient inventory")
	}

	reservation := s.reservationID
	s.stock -= quantity
	s.reservations = append(s.reservations, Reservation{request.GetOrderId(), reservation, request.GetSku(), quantity})
	return &pb.ReserveStockResponse{ReservationId: reservation, RemainingQuantity: s.stock}, nil
}

func (s *Service) Snapshot() (int32, []Reservation) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.stock, append([]Reservation(nil), s.reservations...)
}
