SPEECH WORD BANK
Live speech to text with a word bank. Saves as XML. Two engines: Cloud (Deepgram) and Offline (Whisper).

START: install Node.js 18 or newer (nodejs.org) once. Double-click start.bat. The app opens as a narrow window at localhost:8090.
  The first start needs internet once: it downloads a small helper package (about 40 MB) into the node_modules folder.

CLOUD (Deepgram): top bar > Cloud. Settings > paste your Deepgram API key > Test.

OFFLINE (Whisper):
  1. Double-click get-whisper.bat once (needs internet). It puts the whisper.cpp program in engines\\whisper.
  2. Put Whisper model files (ggml-*.bin) in a folder. Settings > Offline models > "Choose folder..." picks that folder
     (or paste the path). It is remembered. With no choice, the "models" folder next to this program is used.
     You can keep many models: every ggml-*.bin file in the folder (and sub-folders) shows up as its own choice in the top bar.
  3. Top bar > Offline > pick a model > Start listening.
  Which model: tiny and base are fastest, small is a good balance, medium and large are the most accurate but need a fast computer.
  Names ending in .en understand English only (a bit more accurate for English).
  Vosk folders are still listed as a backup. faster-whisper (CTranslate2) folders are not used; use the ggml files.

SETTINGS THAT MATTER
  Language: English by default. The engines are told to expect English only.
  Steady text (default on): a word appears only once it stays the same, so text does not jump around. Turn off for instant text.
  Names and terms: a list such as "Pastor Adeyemi, Deuteronomy, Selah" that helps Whisper spell names correctly.
  Whisper reads each phrase with the previous lines as context and joins unfinished sentences, so lines come out as whole sentences.

COPYING (listening never stops while you copy)
  - Highlight any text: a Pin / Copy bar appears. New lines wait while you select, then appear.
  - Click a time stamp to select that whole line, Shift-click another to select everything between. Then: Copy lines, Copy as paragraph, Pin all.
  - "Copy" menu: last line, last 5, last 10, last 2 minutes, whole transcript, one paragraph, select all.
  - The small copy button on the live strip copies what is being said right now.
  - Keys: C copies (highlighted text, else selected lines, else the last line). P pins. H holds the view. K pauses the input. Esc clears the selection.
  - "Hold view" freezes the screen on demand. "Pause" mutes the input but keeps the session open.

LOOK: light and dark mode plus six colour themes (Settings > Appearance, or the sun/moon button).
AUDIO INPUT: any mic, USB mic, mixer, or a virtual cable such as VB-Cable. "Computer audio" shares a tab or screen with sound.
SAVING: everything autosaves to the "sessions" folder as XML. Export XML / Text / CSV from the bottom bar. Import XML to reopen one.

Your Deepgram key is stored in settings.json in this folder. Do not share that file.
Desktop shortcut: double-click make-shortcut.bat once. To stop the window opening by itself, start with NOOPEN=1.

WHISPER TUNING (environment variables, set before start.bat runs node, e.g. "set WHISPER_THREADS=4")
  WHISPER_THREADS    number of CPU threads (default: all cores up to 4, else 75% of them)
  WHISPER_BEAM       1 = fast greedy (default), 3-5 = slower, slightly more accurate
  WHISPER_LIVE=1     show live preview while speaking (uses a lot of CPU)
  WHISPER_CONTEXT=1  give Whisper the previous lines as context (can cause repeated phrases)
  WHISPER_DEBUG_WAV=0 stop saving the last 20 phrases to engines\whisper\debug (saving is on by default)

IF TEXT IS BAD: speak a sentence, stop, then double-click test-last.bat. It plays the last phrase and shows what Whisper reads from it.
  The program also writes listen.log in this folder (levels and results). Send that file when asking for help.
