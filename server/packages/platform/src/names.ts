// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a name and a text may hold (0.35): the names people read here, of a person, a team and a project,
// and what they write in a thread. A name with a character nobody sees can pass for another, and
// one that turns text around can hide what follows it. The protocol says which characters those are.
import { hasHidden, serverText } from '@mypi/protocol';

/** Whether text is whole: no half of a character, which every program would show or keep its own way. */
export const isWhole = (text: string) => !/\p{Surrogate}/u.test(text);
/** Whether everything in a name can be seen, and stands where it is read. */
export const isPlainName = (name: string) => !hasHidden(name) && isWhole(name);
/** The first `most` characters of a name, never half of one. */
export const cutName = (name: string, most: number) =>
  name
    .trim()
    .slice(0, most)
    .replace(/\p{Surrogate}$/u, '')
    .trimEnd();
/**
 * A name nobody is there to type again (a folder's, or one from before this was judged): as it is
 * when it is plain, else without what cannot be seen. It may be empty then.
 */
export const plainName = (name: string) =>
  isPlainName(name) ? name : serverText(name.replace(/\p{Surrogate}/gu, ''));
/** "Your MyPi" and "Ben's MyPi" are how a MyPi is named beside what it says: no person is. */
export const isAMyPis = (name: string) =>
  /^your mypi$|\p{Letter}['\u2018\u2019\u02bc`\u00b4]s mypi$/iu.test(
    name.normalize('NFKC').replace(/\s+/g, ' ').trim(),
  );
