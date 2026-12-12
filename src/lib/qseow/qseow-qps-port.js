/**
 * The Qlik Sense Proxy Service (QPS) API port of a stock QSEoW installation.
 *
 * Not the hub's port (443) and not QRS (4242): the QPS API is a separate listener that
 * authenticates callers by client certificate, the same certificate Butler Sheet Icons already
 * presents to QRS and the engine.
 *
 * In a module of its own, with no imports, so the command definitions can use it as the
 * `--qpsport` default without loading the HTTP client and certificate code behind it.
 */
export const QSEOW_DEFAULT_QPS_PORT = 4243;
