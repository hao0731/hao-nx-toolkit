import com.fasterxml.jackson.databind.ObjectMapper;
import shop.events.OrderCreated;

public final class ModelRoundTrip {
  public static void main(String[] args) throws Exception {
    var mapper = new ObjectMapper();
    var event = mapper.readValue(System.in, OrderCreated.class);
    if (!"RES-1001".equals(event.getReservationId())
        || !"ORD-1001".equals(event.getOrderId())
        || !"SKU-42".equals(event.getSku())
        || event.getQuantity() != 2
        || event.getItems().length != 1
        || !"SKU-42".equals(event.getItems()[0].getSku())) {
      throw new IllegalStateException("Could not read the event with the generated Java model");
    }
    event.setOrderId("ORD-1002");
    mapper.writeValue(System.out, event);
  }
}
