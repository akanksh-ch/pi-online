import { ButtonDemo } from "./ButtonDemo";
import { ThemeProvider } from "./components/theme-provider";

function App() {
  return (
    <ThemeProvider defaultTheme="system" storageKey="vite-ui-theme">
      <ButtonDemo />
    </ThemeProvider>
  );
}

export default App;
