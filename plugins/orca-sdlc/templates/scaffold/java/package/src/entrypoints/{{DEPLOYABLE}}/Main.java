package entrypoints.{{DEPLOYABLE_SNAKE}};

/** Starts the deployable. Add the HTTP server, consumer or job loop here. */
public final class Main {
    private Main() {}

    public static void main(String[] args) {
        try {
            Composition app = Composition.compose();
            System.out.println("{\"level\":\"info\",\"event\":\"service.started\",\"service\":\""
                    + app.config().service() + "\"}");
        } catch (RuntimeException error) {
            System.out.println("{\"level\":\"error\",\"event\":\"service.failed\","
                    + "\"service\":\"{{DEPLOYABLE}}\",\"exception.type\":\""
                    + error.getClass().getSimpleName() + "\"}");
            System.exit(1);
        }
    }
}
