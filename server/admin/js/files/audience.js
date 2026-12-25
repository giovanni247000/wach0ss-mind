import { isPrivate } from '../archive.js';

// Chi vede un file, e dove l'ha messo ognuno: lo sa solo chi amministra.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../classes.js').AdminClass} AdminClass */
/** @typedef {import('../people.js').User} User */

function canSee(/** @type {User} */ user, /** @type {Item} */ { owner_id: ownerId, class_ids: ids }, /** @type {AdminClass[]} */ classes) {
  const isOwn = ownerId === user.id;
  if (!isOwn && isPrivate(/** @type {any[]} */ (classes), ids)) return false;
  return user.role === 'admin' || (isOwn && !ids.length) || classes.some(({ id, grants }) => ids.includes(id) && grants.some((grant) => grant.user_id === user.id && grant.view));
}

/**
 * Prima chi l'ha già sistemato, poi chi lo vede e non l'ha ancora fatto. Le persone disattivate non contano.
 * @param {Item} item letto con `include=placements`
 * @param {User[]} users
 * @param {AdminClass[]} classes
 * @returns {{ user: User, place: string }[]}
 */
export function placesOf(item, users, classes) {
  const active = users.filter((user) => user.active);
  const placed = active.flatMap((user) => {
    const path = item.placements?.find((placement) => placement.user_id === user.id)?.path;
    return path === undefined ? [] : [{ user, place: path || 'Fuori dalle cartelle' }];
  });
  return [...placed, ...active.filter((user) => !placed.some((one) => one.user === user) && canSee(user, item, classes)).map((user) => ({ user, place: 'Da sistemare' }))];
}
