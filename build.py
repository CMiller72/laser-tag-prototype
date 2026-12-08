# Inlines the libraries and app into one self-contained index.html.  Usage: python3 build.py [out.html]
import os, sys
d = os.path.dirname(os.path.abspath(__file__)) + '/'
s = open(d + 'src/shell.html').read()
for k, f in [('CV', 'vendor/cv.js'), ('ARUCO', 'vendor/aruco.js'), ('DICT', 'vendor/apriltag_36h11.js'), ('PEER', 'vendor/peerjs.min.js'), ('APP', 'src/app.js')]:
    s = s.replace('/*@@%s@@*/' % k, open(d + f).read())
out = sys.argv[1] if len(sys.argv) > 1 else d + 'index.html'
open(out, 'w').write(s); print(out, len(s))
