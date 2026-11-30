package com.tvpainel.app;

/** Erro esperado de operação da TV; a mensagem é segura para mostrar no PC. */
final class TvException extends RuntimeException {

    TvException(String message) {
        super(message);
    }
}
