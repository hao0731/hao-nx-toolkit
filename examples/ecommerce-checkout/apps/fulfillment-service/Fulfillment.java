import com.example.order.events.OrderCreated;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

public final class Fulfillment {
    private record Shipment(String orderId, String reservationId, String sku, int quantity) {}

    public static void main(String[] args) throws Exception {
        var mapper = new ObjectMapper();
        try (var events = Files.newBufferedReader(Path.of(args[0]), StandardCharsets.UTF_8);
             var shipments = Files.newBufferedWriter(Path.of(args[1]), StandardCharsets.UTF_8)) {
            String line;
            while ((line = events.readLine()) != null) {
                var event = mapper.readValue(line, OrderCreated.class);
                var shipment = new Shipment(
                    event.getOrderId(), event.getReservationId(), event.getSku(), event.getQuantity());
                shipments.write(mapper.writeValueAsString(shipment));
                shipments.newLine();
            }
        }
    }
}
