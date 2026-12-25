"""Speech to text. Run by a Python that has faster-whisper: python speech.py FILE"""

import sys


def main(path):
    import av
    from faster_whisper import WhisperModel

    with av.open(path) as file:
        if not file.streams.audio:  # a silent video, which would look like a broken program
            return
    model = WhisperModel("small", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(path, vad_filter=True, beam_size=5)
    sys.stdout.reconfigure(encoding="utf-8")
    print(" ".join(s.text.strip() for s in segments))


if __name__ == "__main__":
    main(sys.argv[1])
