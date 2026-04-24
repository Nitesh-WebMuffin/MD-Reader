import { compareText } from "./utils.js";

export function pickPreferredVoice(voices, storedVoiceURI = "") {
  if (!voices.length) {
    return null;
  }

  if (storedVoiceURI) {
    const storedVoice = voices.find((voice) => voice.voiceURI === storedVoiceURI);

    if (storedVoice) {
      return storedVoice;
    }
  }

  return (
    voices.find((voice) => /google/i.test(`${voice.name} ${voice.voiceURI}`)) ??
    voices.find((voice) => voice.default) ??
    voices.find((voice) => /^en/i.test(voice.lang)) ??
    voices[0]
  );
}

export class SpeechReader {
  constructor({ onBlockStart, onQueueEnd, onStatusChange } = {}) {
    this.synth = "speechSynthesis" in window ? window.speechSynthesis : null;
    this.onBlockStart = onBlockStart;
    this.onQueueEnd = onQueueEnd;
    this.onStatusChange = onStatusChange;
    this.queue = [];
    this.voice = null;
    this.rate = 1;
    this.runToken = 0;
    this.status = "idle";
  }

  isSupported() {
    return Boolean(this.synth);
  }

  getVoices() {
    if (!this.synth) {
      return [];
    }

    return [...this.synth.getVoices()].sort((left, right) => {
      const leftRank = /google/i.test(`${left.name} ${left.voiceURI}`) ? 0 : left.default ? 1 : 2;
      const rightRank = /google/i.test(`${right.name} ${right.voiceURI}`) ? 0 : right.default ? 1 : 2;
      return leftRank - rightRank || compareText(left.name, right.name);
    });
  }

  setQueue(queue) {
    this.queue = Array.isArray(queue) ? queue : [];
  }

  setRate(rate) {
    this.rate = Number(rate) || 1;
  }

  setVoice(voice) {
    this.voice = voice ?? null;
  }

  pause() {
    if (!this.synth || !this.synth.speaking || this.synth.paused) {
      return;
    }

    this.synth.pause();
    this.setStatus("paused");
  }

  play(startIndex = 0, { restart = false } = {}) {
    if (!this.synth || !this.queue.length) {
      return;
    }

    if (this.status === "paused" && this.synth.paused && !restart) {
      this.synth.resume();
      this.setStatus("playing");
      return;
    }

    this.runToken += 1;
    this.cancelNativeSpeech();
    this.setStatus("playing");
    this.speakIndex(startIndex, this.runToken);
  }

  stop() {
    if (!this.synth) {
      this.setStatus("idle");
      return;
    }

    this.runToken += 1;
    this.cancelNativeSpeech();
    this.setStatus("idle");
  }

  cancelNativeSpeech() {
    try {
      this.synth?.cancel();
    } catch {
      // Some browsers can throw if speech is interrupted during navigation.
    }
  }

  setStatus(nextStatus) {
    if (this.status === nextStatus) {
      return;
    }

    this.status = nextStatus;
    this.onStatusChange?.(nextStatus);
  }

  speakIndex(index, token) {
    if (!this.synth || token !== this.runToken) {
      return;
    }

    if (index < 0 || index >= this.queue.length) {
      this.setStatus("idle");
      this.onQueueEnd?.(this.queue.length - 1, this.queue[this.queue.length - 1] ?? null);
      return;
    }

    const item = this.queue[index];
    const utterance = new SpeechSynthesisUtterance(item.text);
    utterance.rate = this.rate;

    if (this.voice) {
      utterance.voice = this.voice;
    }

    utterance.onstart = () => {
      if (token !== this.runToken) {
        return;
      }

      this.onBlockStart?.(index, item);
    };

    utterance.onend = () => {
      if (token !== this.runToken || this.status !== "playing") {
        return;
      }

      const nextIndex = index + 1;

      if (nextIndex >= this.queue.length) {
        this.setStatus("idle");
        this.onQueueEnd?.(index, item);
        return;
      }

      this.speakIndex(nextIndex, token);
    };

    utterance.onerror = () => {
      if (token !== this.runToken || this.status !== "playing") {
        return;
      }

      const nextIndex = index + 1;

      if (nextIndex >= this.queue.length) {
        this.setStatus("idle");
        this.onQueueEnd?.(index, item);
        return;
      }

      this.speakIndex(nextIndex, token);
    };

    try {
      this.synth.speak(utterance);
    } catch {
      this.setStatus("idle");
    }
  }
}
