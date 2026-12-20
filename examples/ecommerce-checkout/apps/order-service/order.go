package order

import (
	"context"

	models "example.com/shop/libs/generated/asyncapi/order-events-go/generated"
	ports "example.com/shop/libs/generated/asyncapi/order-ports-go/generated"
	pb "example.com/shop/libs/generated/protobuf/inventory-rpc-go/generated/shop/inventory/v1"
)

type Service struct {
	Inventory pb.InventoryServiceClient
	Publisher ports.OrderEventPublisher
	Orders    []models.OrderCreated
}

func (s *Service) PlaceOrder(ctx context.Context, id string, sku string, quantity int32, note string) error {
	reply, err := s.Inventory.ReserveStock(ctx, &pb.ReserveStockRequest{
		OrderId:  id,
		Sku:      sku,
		Quantity: quantity,
	})
	if err != nil {
		return err
	}
	event := models.OrderCreated{
		OrderId:       id,
		ReservationId: reply.GetReservationId(),
		Sku:           sku,
		Quantity:      int(quantity),
		Note:          &note,
	}
	s.Orders = append(s.Orders, event)
	return s.Publisher.PublishOrderCreated(ctx, event)
}
