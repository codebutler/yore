// React Todo's view: React components whose elements are toolkit widgets
// (sdk/gui/react.ts). State is a useReducer over ./store.ts; every widget
// property is a prop, every widget event an `on…` prop.

import {
  Box,
  Button,
  Checkbox,
  Fragment,
  Input,
  ListView,
  Segmented,
  Spacer,
  StatusBar,
  Text,
  createRoot,
  h,
  useReducer,
  useState,
  type RefObject,
} from "../../sdk/gui/react.ts";
import { run } from "../../sdk/gui/styled-text.ts";
import { Box as BoxWidget, type Input as InputWidget, type Window } from "../../sdk/gui/toolkit.ts";
import {
  INITIAL,
  isFilter,
  reduce,
  visibleTodos,
  type Filter,
  type Todo,
  type TodoAction,
} from "./store.ts";

const FILTERS = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "done", label: "Done" },
] satisfies readonly { value: Filter; label: string }[];

function AddRow(props: {
  dispatch: (action: TodoAction) => void;
  inputRef: RefObject<InputWidget | null>;
}) {
  const [title, setTitle] = useState("");
  const add = () => {
    if (title.trim() === "") return;
    props.dispatch({ type: "add", title });
    setTitle("");
  };
  return (
    <Box flexRow={true} gap={6} p={8}>
      <Input
        ref={props.inputRef}
        grow={true}
        placeholder="What needs doing?"
        value={title}
        onInput={setTitle}
        onEnter={add}
      />
      <Button look="standard" enabled={title.trim() !== ""} onClick={add}>
        Add
      </Button>
    </Box>
  );
}

function TodoRow(props: { todo: Todo; dispatch: (action: TodoAction) => void }) {
  const { todo, dispatch } = props;
  return (
    <Fragment>
      <Checkbox
        grow={true}
        checked={todo.done}
        text={todo.done ? run(todo.title).strike() : todo.title}
        opacity={todo.done ? 0.6 : 1}
        onChange={(done) => {
          dispatch({ type: "toggle", id: todo.id, done });
        }}
      />
      <Button
        look="ghost"
        icon="close"
        tooltip={`Remove “${todo.title}”`}
        onClick={() => {
          dispatch({ type: "remove", id: todo.id });
        }}
      />
    </Fragment>
  );
}

function TodoApp(props: { inputRef: RefObject<InputWidget | null> }) {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const visible = visibleTodos(state);
  const left = state.todos.filter((todo) => !todo.done).length;
  const done = state.todos.length - left;
  const empty =
    state.filter === "done"
      ? "Nothing done yet."
      : state.filter === "active"
        ? "All done!"
        : "Nothing to do.";
  return (
    <Box flexCol={true} fill={true}>
      <AddRow dispatch={dispatch} inputRef={props.inputRef} />
      <Box padX={8} padB={4}>
        <Segmented
          args={[FILTERS]}
          value={state.filter}
          onChange={(value) => {
            if (isFilter(value)) dispatch({ type: "filter", filter: value });
          }}
        />
      </Box>
      {/* The list asks for each row it shows (past 400 todos, only those
          in view) and renderRow fills it: a portal into the list's row. */}
      <ListView
        grow={true}
        minH={0}
        bordered={false}
        picking={false}
        empty={empty}
        items={visible}
        getKey={(todo) => todo.id}
        rowProps={{ gap: 4, padX: 8, padY: 2 }}
        renderRow={(todo) => <TodoRow todo={todo} dispatch={dispatch} />}
      />
      <StatusBar>
        <Text>
          {left} {left === 1 ? "item" : "items"} left
        </Text>
        <Spacer />
        <Button
          look="ghost"
          enabled={done > 0}
          onClick={() => {
            dispatch({ type: "clear-done" });
          }}
        >
          Clear Done
        </Button>
      </StatusBar>
    </Box>
  );
}

export interface TodoView {
  /** Puts the caret in the add field. */
  focus(): void;
  dispose(): void;
}

export function buildTodoView(window: Window): TodoView {
  // The React tree renders into a box of its own inside the window.
  const content = new BoxWidget().flexCol().fill();
  window.fill().child(content);
  const inputRef: RefObject<InputWidget | null> = { current: null };
  const root = createRoot(content);
  root.render(<TodoApp inputRef={inputRef} />);
  return {
    focus: () => {
      inputRef.current?.focus();
    },
    dispose: () => {
      root.unmount();
    },
  };
}
