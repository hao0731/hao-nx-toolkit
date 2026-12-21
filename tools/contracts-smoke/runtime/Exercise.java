import java.util.concurrent.TimeUnit;

import com.fasterxml.jackson.databind.ObjectMapper;
import events.OrderCreated;
import io.grpc.ManagedChannelBuilder;
import shop.inventory.v1.InventoryServiceGrpc;
import shop.inventory.v1.Quantity;
import shop.inventory.v1.ReserveStockRequest;

public final class Exercise {
  public static void main(String[] args) throws Exception {
    if (args.length == 0) {
      var mapper = new ObjectMapper();
      var event = mapper.readValue(System.in, OrderCreated.class);
      if (!"ORD-1001".equals(event.getOrderId())
          || event.getQuantity() != 2 || event.getItems().length != 1
          || !"SKU-42".equals(event.getItems()[0].getSku())) {
        throw new IllegalStateException("Wrong order event");
      }
      event.setOrderId("ORD-1002");
      mapper.writeValue(System.out, event);
      return;
    }

    var channel = ManagedChannelBuilder.forTarget(args[0]).usePlaintext().build();
    try {
      var request = ReserveStockRequest.newBuilder()
          .setQuantity(Quantity.newBuilder().setUnits(2))
          .build();
      var response = InventoryServiceGrpc.newBlockingStub(channel)
          .withDeadlineAfter(5, TimeUnit.SECONDS).reserveStock(request);
      if (response.getRemainingQuantity() != 3) {
        throw new IllegalStateException("Expected 3 remaining units");
      }
    } finally {
      channel.shutdownNow();
      channel.awaitTermination(5, TimeUnit.SECONDS);
    }
  }
}
