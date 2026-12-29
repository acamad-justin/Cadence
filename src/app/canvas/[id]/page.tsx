import {CanvasEditor} from '@/features/canvas/CanvasEditor';
export default async function CanvasBoardPage({params}:{params:Promise<{id:string}>}){const {id}=await params;return <CanvasEditor key={id} boardId={id}/>;}
