import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HttpClient, HttpFolder, SavedRequest } from '../src/contracts/http-client';
import { HttpLibrary, indexFolders } from '../src/renderer/pages/http-library';
import { HttpProjectContext } from '../src/renderer/pages/http-project-context';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function getAttr(el: ElementNode, name: string): string | undefined {
  return el.attrs.find((attr) => attr.name === name)?.value;
}

function hasClass(el: ElementNode, cls: string): boolean {
  return (getAttr(el, 'class') ?? '').split(/\s+/).includes(cls);
}

function findElements(nodes: ChildNode[], predicate: (el: ElementNode) => boolean): ElementNode[] {
  const found: ElementNode[] = [];
  for (const node of nodes) {
    if (isElement(node)) {
      if (predicate(node)) found.push(node);
      found.push(...findElements(node.childNodes, predicate));
    }
  }
  return found;
}

describe('HttpLibrary sibling request alignment', () => {
  it('reserves an identical leading slot for sibling requests with and without examples', () => {
    const folderId = '11111111-1111-4111-8111-111111111111';
    const folders: HttpFolder[] = [{ id: folderId, parentId: null, name: 'emailGuessTask' }];
    const entries: SavedRequest[] = [
      {
        id: '22222222-2222-4222-8222-222222222222',
        folderId,
        name: '添加猜测的email列表 Spec Ver',
        request: { method: 'POST', url: 'https://example.invalid/spec', headers: [], body: '' },
        examples: [],
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        folderId,
        name: '猜测被删除了email的人',
        request: { method: 'POST', url: 'https://example.invalid/deleted', headers: [], body: '' },
        examples: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            name: '成功',
            query: '',
            body: '{}',
            contentType: 'application/json',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        folderId,
        name: '实时通知流',
        kind: 'websocket',
        request: { url: 'wss://example.invalid/ws', format: 'json', body: '', headers: [] },
      },
    ];

    const html = renderToStaticMarkup(
      <HttpProjectContext.Provider value={{ id: 'proj-1', client: {} as HttpClient, picker: null }}>
        <HttpLibrary
          hidden={false}
          libraryId="http-lib"
          libraryReady={true}
          projectPolicy={{}}
          projectQuery={[]}
          entries={entries}
          index={indexFolders(folders)}
          activeId={entries[1]!.id}
          open={() => {}}
          exampleAction={() => {}}
          copy={() => {}}
          deleted={() => {}}
          running={() => false}
          variables={[]}
          baseVariables={[]}
          foldersChanged={() => {}}
          entriesChanged={() => {}}
        />
      </HttpProjectContext.Provider>,
    );

    const fragment = parseFragment(html);
    const rows = findElements(fragment.childNodes, (el) => hasClass(el, 'http-library-row'));

    const findRowByTitle = (title: string) =>
      rows.find((row) =>
        findElements(row.childNodes, (el) => hasClass(el, 'http-item') && getAttr(el, 'title') === title).length > 0,
      );

    const withoutExamplesRow = findRowByTitle('添加猜测的email列表 Spec Ver');
    const withExamplesRow = findRowByTitle('猜测被删除了email的人');
    const websocketRow = findRowByTitle('实时通知流');
    const childExampleRow = findRowByTitle('成功');

    assert.ok(withoutExamplesRow, 'expected row without examples');
    assert.ok(withExamplesRow, 'expected row with examples');
    assert.ok(websocketRow, 'expected websocket row');
    assert.ok(childExampleRow, 'expected expanded child example row');

    const firstElement = (row: ElementNode) => row.childNodes.find(isElement);

    const toggleEl = firstElement(withExamplesRow);
    assert.ok(toggleEl && toggleEl.tagName === 'button' && hasClass(toggleEl, 'http-example-toggle'));

    for (const row of [withoutExamplesRow, websocketRow]) {
      const spacerEl = firstElement(row);
      assert.ok(spacerEl, 'expected leading element before .http-item');
      assert.equal(spacerEl.tagName, 'span');
      assert.ok(hasClass(spacerEl, 'http-example-spacer'));
      assert.equal(getAttr(spacerEl, 'aria-hidden'), 'true');
    }

    const childFirstEl = firstElement(childExampleRow);
    assert.ok(childFirstEl && childFirstEl.tagName === 'button' && hasClass(childFirstEl, 'http-item'));

    const css = readFileSync('src/renderer/pages/http.css', 'utf8');
    assert.match(css, /\.http-example-spacer\b/);
  });
});
