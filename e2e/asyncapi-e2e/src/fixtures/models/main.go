package main

import (
	"encoding/json"
	"os"

	events "example.com/contracts/libs/generated/asyncapi/order-go/generated"
)

func main() {
	var event events.OrderCreated
	if err := json.NewDecoder(os.Stdin).Decode(&event); err != nil {
		panic(err)
	}
	if event.ReservationId != "RES-1001" || event.Sku != "SKU-42" ||
		event.Quantity != 2 || len(event.Items) != 1 || event.Items[0].Sku != "SKU-42" {
		panic("Could not read the event with the generated Go model")
	}
	if err := json.NewEncoder(os.Stdout).Encode(event); err != nil {
		panic(err)
	}
}
