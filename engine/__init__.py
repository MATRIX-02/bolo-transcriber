"""Transcriber engine: Whisper transcription and modules, served over HTTP to the desktop app.

Modules (each a file here) register HTTP routes with `server.route`. Core: jobs, transcribe, library.
Optional modules are switched on in config.json -> "modules" and do nothing when off.
"""
