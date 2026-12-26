import { useWaitingList } from "../live/waiting-rows.js";
import { CanvasWorkbench, type CanvasWorkbenchProps } from "./CanvasWorkbench.js";

export type BoardProps = Omit<CanvasWorkbenchProps, "waitingList">;

export function TestBoard(props: BoardProps) {
  const waitingList = useWaitingList({ waiting: props.waiting, tickets: props.tickets, topics: props.topics, batches: props.board?.batches });
  return <CanvasWorkbench {...props} waitingList={waitingList} />;
}
