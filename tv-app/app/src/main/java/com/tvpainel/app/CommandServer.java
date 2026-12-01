package com.tvpainel.app;

import java.io.DataInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

import fi.iki.elonen.NanoHTTPD;

/** Servidor HTTP da TV (porta 8765) que recebe comandos do app do PC. */
final class CommandServer extends NanoHTTPD {

    static final int PORT = 8765;
    private static final int MAX_BODY_BYTES = 256 * 1024;
    /** A imagem da tela de descanso vem em base64 (até 4 MB) dentro do JSON. */
    private static final int MAX_IDLE_BODY_BYTES = ApiRouter.MAX_IDLE_BASE64 + 4 * 1024;
    private static final String IDLE_PATH = "/api/idle";
    private static final String JSON_MIME = "application/json; charset=utf-8";

    private final ApiRouter router;

    CommandServer(int port, ApiRouter router) {
        super(port);
        this.router = router;
    }

    @Override
    public Response serve(IHTTPSession session) {
        ApiRouter.Result result;
        boolean bodyUnread = false;
        try {
            String body = readBody(session);
            String method = session.getMethod() == null ? null : session.getMethod().name();
            String token = session.getHeaders().get("x-tv-token");
            result = router.route(method, session.getUri(), token, body, session.getRemoteIpAddress());
        } catch (BodyTooLargeException e) {
            result = ApiRouter.error(413, "Requisição grande demais.");
            bodyUnread = true;
        } catch (IOException | NumberFormatException e) {
            result = ApiRouter.error(400, "Não foi possível ler a requisição.");
            bodyUnread = true;
        }
        Response response = newFixedLengthResponse(new HttpStatus(result.status), JSON_MIME, result.body);
        response.addHeader("Cache-Control", "no-store");
        if (bodyUnread) {
            // O corpo não lido ficaria no socket e seria lido como a "próxima" requisição.
            response.addHeader("Connection", "close");
        }
        return response;
    }

    private static String readBody(IHTTPSession session) throws IOException {
        String header = session.getHeaders().get("content-length");
        if (header == null) {
            return "";
        }
        long length = Long.parseLong(header.trim());
        long limit = IDLE_PATH.equals(session.getUri()) ? MAX_IDLE_BODY_BYTES : MAX_BODY_BYTES;
        if (length < 0 || length > limit) {
            throw new BodyTooLargeException();
        }
        byte[] buffer = new byte[(int) length];
        new DataInputStream(session.getInputStream()).readFully(buffer);
        return new String(buffer, StandardCharsets.UTF_8);
    }

    private static final class BodyTooLargeException extends IOException {
    }

    /** Status HTTP arbitrário (o enum do NanoHTTPD não cobre todos os códigos). */
    private static final class HttpStatus implements Response.IStatus {
        private final int code;

        HttpStatus(int code) {
            this.code = code;
        }

        @Override
        public String getDescription() {
            return code + " " + reason(code);
        }

        @Override
        public int getRequestStatus() {
            return code;
        }

        private static String reason(int code) {
            switch (code) {
                case 200: return "OK";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 404: return "Not Found";
                case 405: return "Method Not Allowed";
                case 413: return "Payload Too Large";
                case 429: return "Too Many Requests";
                case 503: return "Service Unavailable";
                default: return "Error";
            }
        }
    }
}
