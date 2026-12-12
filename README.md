# Panda Code Desktop

A desktop window for [Panda Code](https://github.com/adammarosvari01-web/panda-code), a coding agent for local AI.
It runs the real `panda.js` engine, so tools, slash commands and permission prompts work as they do in the terminal.

## Windows

1. Install [Ollama](https://ollama.com) and pull a model, for example `ollama pull qwen3.8`.
2. Download `PandaCode.exe` from [Releases](../../releases/latest) and run it.

The `.exe` includes Node.js and the engine. It is not code-signed, so Windows SmartScreen may warn you:
choose **More info**, then **Run anyway**. The first start takes a few seconds while it unpacks.

## Linux

```sh
pip install --user PySide6   # skip if you already have it
git clone https://github.com/adammarosvari01-web/panda-code-desktop
cd panda-code-desktop && ./install-linux.sh
```

Needs Node.js and Ollama. An installed Panda Code is used if present, otherwise the copy in `engine/`.

## License

MIT. Panda Code can read, write and run things on your computer: read each permission prompt before approving it.
The disclaimer and terms of the [main project](https://github.com/adammarosvari01-web/panda-code#disclaimer-and-terms-of-use) apply.
