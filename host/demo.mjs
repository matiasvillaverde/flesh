// Deliberately small, reproducible fixtures, never added to a personal profile.
export function seed(store) {
  function add(entry) {
    const p = store.propose({ op: 'create', entry }, 'example')
    return store.resolve({ id: p.id, digest: p.digest, accept: true }).entry
  }
  function at(offset, hour, minute = 0) {
    const d = new Date(store.clock())
    d.setDate(d.getDate() + offset)
    d.setHours(hour, minute, 0, 0)
    return d.getTime()
  }
  add({ kind: 'task', title: 'Book the ferry to Hiddensee', urgent: true,
    body: 'Two bikes, two passengers. Check the return boat before booking.', due: at(0, 10, 30) })
  add({ kind: 'task', title: 'Pick up the camera film', due: at(0, 15) })
  add({ kind: 'task', title: 'Share the cycling route with Ada', due: at(1, 11) })
  add({ kind: 'note', title: 'Hiddensee · ferry times',
    body: 'The Saturday crossing leaves at 10:40 from Schaprode. Arrive 20 minutes early. The last boat back leaves at 18:20.\n\nReserve bike spaces in advance. Bring the paper tickets.' })
  add({ kind: 'note', title: 'Packing list', body: 'Bike lights, thermos, windbreaker, notebook, film and a map of the island.' })
  add({ kind: 'memory', title: 'Trip preferences', body: 'Take the train if it adds less than an hour. Choose a quiet carriage.' })
  store.propose({ op: 'create', entry: { kind: 'memory', title: 'Ferry crossings',
    body: 'Leave 20 minutes to board with the bikes.' } }, 'example')
}
