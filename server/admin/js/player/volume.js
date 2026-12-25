// Quanto forte: il volume scelto e il muto, che si ricordano, e quanto ne lascia il timer mentre spegne la musica.

export class Volume {
  #audios;
  #prefs;
  #changed;
  #fade = 1;

  /** @param {HTMLAudioElement[]} audios @param {import('../parts.js').Context['prefs']} prefs @param {() => void} changed */
  constructor(audios, prefs, changed) {
    this.#audios = audios;
    this.#prefs = prefs;
    this.#changed = changed;
    this.#apply();
  }

  /** Falso su iPhone e iPad: lì il volume è solo quello dei tasti. */
  get canChange() {
    const [audio] = this.#audios;
    const { volume } = audio;
    audio.volume = volume > 0.5 ? 0.2 : 0.8;
    const can = audio.volume !== volume;
    audio.volume = volume;
    return can;
  }
  get level() {
    return Math.min(1, Math.max(0, this.#prefs.get('player.volume', 1)));
  }
  set level(value) {
    this.#prefs.set('player.volume', value);
    // Chi muove il volume vuole sentire.
    this.isMuted = false;
  }
  get isMuted() {
    return this.#prefs.get('player.muted', false);
  }
  set isMuted(on) {
    this.#prefs.set('player.muted', on);
    this.#apply();
    this.#changed();
  }
  /** Quanto resta del volume scelto, mentre il timer di spegnimento lo abbassa. */
  set fade(/** @type {number} */ value) {
    this.#fade = value;
    this.#apply();
  }
  #apply() {
    for (const audio of this.#audios) {
      audio.volume = this.level * this.#fade;
      audio.muted = this.isMuted;
    }
  }
}
