const freeThreads : thread[] = []

function runCallBack<T extends unknown[]>(callback : (...args : T) => void, thread : thread, ...args : T): void {
    if(typeof(callback) !== "function") return
    callback(...args)
    if (freeThreads.size() < 64) {
        freeThreads.push(thread)
    }
}

function yielder() : void {
    while (true) {
        runCallBack(...(coroutine.yield() as unknown as [Callback, thread, ...unknown[]]))
    }
}

export interface connection {
    disconnect() : void,
}

interface node<T extends unknown[]> {
    fn? : (...args : T) => void,
    next? : node<T>,
    prev? : node<T>,
    connected : boolean,
    waiter? : thread,
}

export class hook<T extends unknown[] = []> {
    private _head? : node<T>

    private link(fn : (...args : T) => void, waiter? : thread) : connection {
        const head = this._head
        const node : node<T> = {
            fn,
            next: head,
            prev: undefined,
            connected: true,
            waiter,
        }
        if (head) {
            head.prev = node
        }
        this._head = node
        return {
            disconnect: () => {
                if (!node.connected) return
                node.connected = false
                node.fn = undefined
                node.waiter = undefined

                const prev = node.prev
                const next = node.next

                if (prev) {
                    prev.next = next
                } else {
                    this._head = next
                }

                if (next) {
                    next.prev = prev
                }
                node.prev = undefined
                node.next = undefined
            }
        }
    }
    
    /** runs given function upon given hook firing
     * @param fn function to run when hook fires
     */
    public listen(fn : (...args : T) => void) : connection {
        if (typeof(fn) !== "function") {
            error(`invalid argument type for 'fn' (function expected, got ${typeOf(fn)})`, 2)
        }
        return this.link(fn)
    }

    /** runs given function upon given hook firing, but only once
     * @param fn function to run when hook fires
     */
    public once(fn : (...args : T) => void) : connection {
        if (typeof(fn) !== "function") {
            error(`invalid argument type for 'fn' (function expected, got ${typeOf(fn)})`, 2)
        }
        let connection : connection

        connection = this.listen((...args : T) => {
            connection.disconnect()
            fn(...args)
        })
        return connection
    }

    /** waits for the hook to fire, then returns the arguments passed to the hook
     */
    public wait() : LuaTuple<T> {
        const running = coroutine.running()
        let connection : connection

        connection = this.link((...args) => {
            connection.disconnect()
            if (coroutine.status(running) === "suspended") {
                task.spawn(running, ...args)
            }
        }, running)

        return coroutine.yield() as LuaTuple<T>
    }
    
    /** fires the hook, running all connected functions
     * @param args arguments to be fired over the hook
     */
    public send(...args : T) : void {
        const list : node<T>[] = []
        let current = this._head

        while (current) {
            if (current.connected && current.fn) {
                list.push(current)
            }
            current = current.next
        }

        for (const node of list) {
            if(node.connected && node.fn) {
                let thread = freeThreads.pop()
                while(thread && coroutine.status(thread) !== "suspended") {
                    thread = freeThreads.pop()
                }
                if(!thread) {
                    thread = coroutine.create(yielder)
                    coroutine.resume(thread)
                }
                task.spawn(thread, node.fn, thread, ...args)
            }
        }
    }

    /** disconnects all listeners from the hook, and resumes any threads waiting on the hook
     */
    public disconnectAll() : void {
        let node = this._head
        this._head = undefined
        let waiters : thread[] | undefined

        while (node) {
            const nextNode = node.next
            const waiter = node.waiter

            if (waiter && coroutine.status(waiter) === "suspended") {
                if (!waiters) waiters = []
                waiters.push(waiter)
            }
            node.connected = false
            node.fn = undefined
            node.waiter = undefined
            node.prev = undefined
            node.next = undefined
            node = nextNode
        }

        if(waiters) {
            for (const waiter of waiters) {
                if (coroutine.status(waiter) === "suspended") {
                    task.spawn(waiter)
                }
            }
            task.spawn(
                error,
                debug.traceback(`disconnectAll resumed ${waiters.size()} thread(s) waiting on this hook; wait() returned nothing`, 2),
            )
        }
    }
    
    /** returns true if the hook has any listeners, false otherwise
     */
    public hasListeners() : boolean {
        return this._head !== undefined
    }
}
