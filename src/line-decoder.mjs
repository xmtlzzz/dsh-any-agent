/**
 * 行式 UTF-8 解码器。
 *
 * Node 的 stream 回调给的是 Buffer；直接对每个 chunk 调 `toString('utf8')`
 * 会在 chunk 边界把一个多字节字符（中文/emoji）截成 U+FFFD，JSON 仍然合法，
 * 但内容被静默改写。StringDecoder 会跨 chunk 保留未完成的多字节序列。
 *
 * 同时负责按 `\n` 切行；行内保留 `\r`，由调用方按需 trim。
 */
import { StringDecoder } from 'node:string_decoder';

export class LineDecoder {
  #decoder = new StringDecoder('utf8');
  #buf = '';
  #skipping = false;
  #maxLineChars;
  #onOverflow;

  constructor({ maxLineChars = 16 * 1024 * 1024, onOverflow = undefined } = {}) {
    if (!Number.isSafeInteger(maxLineChars) || maxLineChars < 0) throw new RangeError('Invalid maxLineChars');
    this.#maxLineChars = maxLineChars;
    this.#onOverflow = onOverflow;
  }

  /** 喂一个 Buffer；返回本轮切出的完整行（不含换行符）。 */
  push(chunk) {
    return this.#drain(this.#decoder.write(chunk), false);
  }

  /** EOF：把 decoder 里残留的半个字符和最后一行一起吐出来。 */
  end() {
    return this.#drain(this.#decoder.end(), true);
  }

  #drain(chunk, flush) {
    const lines = [];
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf('\n', start);
      const end = newline < 0 ? chunk.length : newline;
      if (!this.#skipping) {
        if (this.#buf.length + end - start > this.#maxLineChars) {
          this.#buf = '';
          this.#skipping = true;
          this.#onOverflow?.();
        } else {
          this.#buf += chunk.slice(start, end);
          if (newline >= 0 || (flush && this.#buf)) lines.push(this.#buf);
        }
      }
      if (newline < 0 && !flush) break;
      this.#buf = '';
      this.#skipping = false;
      if (newline < 0) break;
      start = newline + 1;
    }
    return lines;
  }
}
