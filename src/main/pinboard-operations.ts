import type { Pinboard } from './pinboard';
import type { pinboardChannels } from '../contracts/pinboard';

// Native clipboard and screen capture have separate browser implementations.
export type BoardOperation = Exclude<keyof typeof pinboardChannels, 'exportView' | 'addFile' | 'saveFile'>;
export const boardArity = {
  inbox: 1, placeInbox: 3, discardInbox: 1,
  reshapeCraft: 2, editCraft: 2, setLinkStyle: 1,
  palette: 1, setPalette: 2, addDrawing: 2,
  walls: 0, createWall: 1, background: 1, setBackground: 2, list: 1,
  paste: 1, copy: 1, addText: 2, remove: 1, move: 3,
  addPanel: 2, updatePanel: 2, resizeTaskPanel: 2, rememberTasks: 2, clearRows: 2,
  links: 1, connect: 1, disconnect: 1,
  setAngle: 2, setScalePercent: 2, setLock: 2, resizeText: 2, setTextFont: 2,
  originalPhoto: 1, setPhotoStyle: 2, setPhotoStamp: 2, setStationery: 2,
  addMark: 2, updateMark: 2, addSticker: 2, cutouts: 0, saveSticker: 1, addCutout: 2,
  addCollage: 2, editFilm: 2, setPocket: 2,
} satisfies Record<BoardOperation, number>;
export const boardOperations = Object.keys(boardArity) as BoardOperation[];

export function runBoardOperation(pinboard: Pinboard, operation: BoardOperation, args: unknown[]) {
  if (args.length !== boardArity[operation]) throw new Error('无效的墙面操作');
  switch (operation) {
    case 'placeInbox': return pinboard.placeInbox(args[0], args[1], args[2]);
    case 'inbox': return pinboard.inbox(args[0]);
    case 'discardInbox': return pinboard.discardInbox(args[0]);
    case 'move': {
      const [id, x, y] = args;
      if (typeof id !== 'number' || typeof x !== 'number' || typeof y !== 'number') throw new Error('无效的便利贴位置');
      return pinboard.move(id, x, y);
    }
    case 'setLinkStyle': case 'connect': case 'disconnect': return pinboard[operation](args[0]);
    case 'editCraft': case 'reshapeCraft': case 'setPalette': case 'addDrawing': case 'addCollage': case 'editFilm': case 'setPocket': case 'addCutout': case 'rememberTasks': case 'clearRows': case 'addMark': case 'updateMark': case 'setStationery': case 'setPhotoStamp': case 'addSticker': case 'addPanel': case 'updatePanel': case 'setBackground': case 'setAngle': case 'setTextFont': case 'resizeTaskPanel': case 'resizeText': case 'setScalePercent': case 'setLock': case 'setPhotoStyle':
      if (typeof args[0] !== 'number') throw new Error('无效的面板');
      return pinboard[operation](args[0], args[1]);
    case 'walls': case 'cutouts': return pinboard[operation]();
    case 'saveSticker': return pinboard.saveSticker(args[0]);
    case 'createWall': return pinboard.createWall(args[0]);
    case 'addText':
      if (typeof args[1] !== 'number') throw new Error('无效的墙');
      return pinboard.addText(args[0], args[1]);
    case 'palette': case 'background': case 'list': case 'paste':
    case 'links': case 'originalPhoto': case 'copy': case 'remove':
      if (typeof args[0] !== 'number') throw new Error('无效的便利贴');
      return pinboard[operation](args[0]);
  }
}

export function changesBoard(operation: BoardOperation) {
  return !['inbox','list','walls','palette','background','originalPhoto','cutouts','links','copy','rememberTasks'].includes(operation);
}
