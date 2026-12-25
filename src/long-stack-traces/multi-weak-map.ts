class Node<Value> {
  public value: undefined | Value;
  private readonly map = new Map<unknown, Node<Value>>();

  private readonly weakMap = new WeakMap<object, Node<Value>>();

  public getChildNode(key: unknown): Node<Value> | null {
    return (isWeakMapKey(key) ? this.weakMap.get(key) : this.map.get(key)) ?? null;
  }

  public getOrCreateChildNode(key: unknown): Node<Value> {
    let childNode = this.getChildNode(key);

    if (childNode) {
      return childNode;
    }

    childNode = new Node();

    if (isWeakMapKey(key)) {
      this.weakMap.set(key, childNode);
    } else {
      this.map.set(key, childNode);
    }

    return childNode;
  }
}

export class MultiWeakMap<Keys extends unknown[], Value> {
  private readonly rootNode = new Node<Value>();

  public delete(keys: Keys): void {
    const node = this.findNode(keys);
    if (node) {
      node.value = undefined;
    }
  }

  public get(keys: Keys): null | Value {
    return this.findNode(keys)?.value ?? null;
  }

  public set(keys: Keys, value: Value): void {
    let node = this.rootNode;

    for (const key of keys) {
      node = node.getOrCreateChildNode(key);
    }

    node.value = value;
  }

  private findNode(keys: Keys): Node<Value> | null {
    let node: Node<Value> | null = this.rootNode;

    for (const key of keys) {
      node = node.getChildNode(key);

      if (!node) {
        return null;
      }
    }

    return node;
  }
}

function isWeakMapKey(key: unknown): key is object {
  return key !== null && (typeof key === 'object' || typeof key === 'function');
}
