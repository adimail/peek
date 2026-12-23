"""The web server under both the preview and sharing."""
import os
import socketserver
import sys
import threading
from collections import Counter
from http.server import ThreadingHTTPServer


class Server(ThreadingHTTPServer):
    request_queue_size = 128
    allow_reuse_address = os.name != "nt"  # on Windows this would let two programs share a port
    allow_reuse_port = False
    most, most_each = 0, 0  # connections at once, in all and from one address; 0 is no limit

    def __init__(self, *args):
        self._open, self._counting = Counter(), threading.Lock()
        super().__init__(*args)

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)  # HTTPServer adds a slow name lookup here
        self.server_name, self.server_port = self.server_address[:2]

    def handle_error(self, request, client_address):
        """Browsers drop connections all the time, when a tab closes for example.
        Handlers deal with their own errors, so an OSError here is only that."""
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request, client_address)

    def process_request(self, request, client_address):
        ip = client_address[0]
        with self._counting:
            full = (self.most and sum(self._open.values()) >= self.most
                    or self.most_each and self._open[ip] >= self.most_each)
            if not full:
                self._open[ip] += 1
        if full:
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:  # no thread could be started
            self._closed(ip)
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._closed(client_address[0])

    def _closed(self, ip):
        with self._counting:
            self._open[ip] -= 1
            if self._open[ip] <= 0:
                del self._open[ip]
