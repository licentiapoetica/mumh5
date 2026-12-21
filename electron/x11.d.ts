declare module 'x11' {
  import type { EventEmitter } from 'node:events';

  type Reply<T> = (error: Error | null, result: T) => void;

  export interface XClient extends EventEmitter {
    screenNum: number;
    terminate(): void;
    ChangeWindowAttributes(window: number, attributes: { eventMask: number }): void;
    InternAtom(onlyIfExists: number, name: string, callback: Reply<number>): void;
    GetProperty(remove: number, window: number, property: number, type: number, offset: number, length: number,
      callback: Reply<{ format: number; data: Buffer }>): void;
    GetWindowAttributes(window: number, callback: Reply<{ mapState: number; overrideRedirect: number; klass: number }>): void;
    GetGeometry(window: number, callback: Reply<{ width: number; height: number; borderWidth: number }>): void;
    TranslateCoordinates(source: number, target: number, x: number, y: number,
      callback: Reply<{ sameScreen: number; destX: number; destY: number }>): void;
    QueryTree(window: number, callback: Reply<{ children: number[] }>): void;
  }

  export const eventMask: Record<'StructureNotify' | 'SubstructureNotify' | 'PropertyChange', number>;
  export interface XDisplay { client: XClient; screen: { root: number }[] }
  export function createClient(options: { disableBigRequests: boolean },
    callback: Reply<XDisplay>): XClient;
}
