// The todo list's state and the changes the view dispatches: a pure reducer
// (React's useReducer), importable headless under bun test.

export interface Todo {
  readonly id: number;
  readonly title: string;
  readonly done: boolean;
}

export type Filter = "all" | "active" | "done";

export interface TodoState {
  readonly todos: readonly Todo[];
  readonly nextId: number;
  readonly filter: Filter;
}

export type TodoAction =
  | { readonly type: "add"; readonly title: string }
  | { readonly type: "toggle"; readonly id: number; readonly done: boolean }
  | { readonly type: "remove"; readonly id: number }
  | { readonly type: "clear-done" }
  | { readonly type: "filter"; readonly filter: Filter };

export const INITIAL: TodoState = {
  todos: [
    { id: 1, title: "Try the React bindings", done: true },
    { id: 2, title: "Write a todo", done: false },
    { id: 3, title: "Check it off", done: false },
  ],
  nextId: 4,
  filter: "all",
};

export function reduce(state: TodoState, action: TodoAction): TodoState {
  switch (action.type) {
    case "add": {
      const title = action.title.trim();
      if (title === "") return state;
      return {
        ...state,
        todos: [...state.todos, { id: state.nextId, title, done: false }],
        nextId: state.nextId + 1,
      };
    }
    case "toggle":
      return {
        ...state,
        todos: state.todos.map((todo) =>
          todo.id === action.id ? { ...todo, done: action.done } : todo,
        ),
      };
    case "remove":
      return { ...state, todos: state.todos.filter((todo) => todo.id !== action.id) };
    case "clear-done":
      return { ...state, todos: state.todos.filter((todo) => !todo.done) };
    case "filter":
      return { ...state, filter: action.filter };
  }
}

export function visibleTodos(state: TodoState): readonly Todo[] {
  if (state.filter === "active") return state.todos.filter((todo) => !todo.done);
  if (state.filter === "done") return state.todos.filter((todo) => todo.done);
  return state.todos;
}

export function isFilter(value: string): value is Filter {
  return value === "all" || value === "active" || value === "done";
}
