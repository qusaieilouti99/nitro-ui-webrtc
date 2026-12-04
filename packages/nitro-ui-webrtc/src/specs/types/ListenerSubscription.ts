/** Handle returned when registering an event listener. Call `remove()` to stop receiving events. */
export interface ListenerSubscription {
  remove: () => void
}
