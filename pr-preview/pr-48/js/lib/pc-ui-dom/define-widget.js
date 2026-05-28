// defineWidget — props normalization shared by every widget impl.
// Lets apps call widgets two ways that both compile to the same props
// object once JSX is added later:
//
//   Direct:   VStack({ gap: 8 }, child1, child2)
//             Button({ label: "OK", onClick: fn })
//   JSX:      <VStack gap={8}><Child1/><Child2/></VStack>
//             <Button label="OK" onClick={fn} />
//
// Varargs children → props.children array; a JSX-style single-child
// scalar gets arrayified.

export function defineWidget(impl) {
  return function widget(props, ...rest) {
    let p = props || {};
    if (rest.length > 0) {
      p = { ...p, children: rest };
    } else if (p.children != null && !Array.isArray(p.children)) {
      p = { ...p, children: [p.children] };
    }
    return impl(p);
  };
}
