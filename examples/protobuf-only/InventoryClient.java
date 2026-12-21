import com.example.shop.inventory.v1.InventoryServiceGrpc;
import com.example.shop.inventory.v1.ReserveStockRequest;
import com.example.shop.inventory.v1.ReserveStockResponse;
import io.grpc.ManagedChannel;
import io.grpc.ManagedChannelBuilder;
import io.grpc.StatusRuntimeException;
import java.util.concurrent.TimeUnit;

public final class InventoryClient {
    public static void main(String[] args) throws InterruptedException {
        ManagedChannel channel = ManagedChannelBuilder.forTarget(args[0]).usePlaintext().build();
        try {
            ReserveStockRequest request = ReserveStockRequest.newBuilder()
                .setOrderId(args[1])
                .setSku(args[2])
                .setQuantity(Integer.parseInt(args[3]))
                .build();
            ReserveStockResponse reply = InventoryServiceGrpc.newBlockingStub(channel)
                .withDeadlineAfter(10, TimeUnit.SECONDS).reserveStock(request);
            System.out.printf("OK %s %d%n", reply.getReservationId(), reply.getRemainingQuantity());
        } catch (StatusRuntimeException failure) {
            System.out.println(failure.getStatus().getCode().name());
        } finally {
            channel.shutdownNow().awaitTermination(5, TimeUnit.SECONDS);
        }
    }
}
