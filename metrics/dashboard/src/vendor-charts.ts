// 분석 화면이 쓰는 그래프 부품(Apache ECharts, Apache-2.0). 쓰는 종류만 골라 한 파일로 묶어 대시보드와 함께 올린다(밖에서 불러오지 않는다).
import * as echarts from 'echarts/core'
import { BarChart, BoxplotChart, FunnelChart, HeatmapChart, LineChart, PieChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent, DataZoomComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([BarChart, BoxplotChart, FunnelChart, HeatmapChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent, DataZoomComponent, CanvasRenderer])
;(globalThis as unknown as { CoworkerCharts: typeof echarts }).CoworkerCharts = echarts
