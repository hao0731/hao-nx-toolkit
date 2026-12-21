package order

import (
	"context"
	"encoding/json"

	models "example.com/shop/libs/generated/asyncapi/order-events-go/generated"
	ports "example.com/shop/libs/generated/asyncapi/order-ports-go/generated"
)

type JSONLPublisher struct {
	Encoder   *json.Encoder
	Published int
}

var _ ports.OrderEventPublisher = (*JSONLPublisher)(nil)

func (p *JSONLPublisher) PublishOrderCreated(_ context.Context, event models.OrderCreated) error {
	if err := p.Encoder.Encode(event); err != nil {
		return err
	}
	p.Published++
	return nil
}
