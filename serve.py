"""在自己的電腦上開：python serve.py，再用瀏覽器開 http://localhost:8017"""
import functools, http.server, os
H = http.server.SimpleHTTPRequestHandler; H.extensions_map.update({".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"})
http.server.ThreadingHTTPServer(("127.0.0.1", 8017), functools.partial(H, directory=os.path.dirname(os.path.abspath(__file__)))).serve_forever()
