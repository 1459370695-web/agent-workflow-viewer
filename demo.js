'use strict'
// Inline copy for offline file viewing. See examples/workflows.json.
const demoWorkflows = {
  "version": 1,
  "workflows": [
    {
      "id": "cycling",
      "title": "城市骑行周报",
      "summary": "用模拟骑行数据找出周末热门路线，完成路线图、编辑复核与发布稿。",
      "agents": [
        {"id":"editor","name":"南桥","role":"主编"},
        {"id":"data","name":"青屿","role":"数据分析","parent":"editor"},
        {"id":"audit","name":"白露","role":"数据校验","parent":"data"},
        {"id":"route","name":"远山","role":"路线编辑","parent":"editor"},
        {"id":"map","name":"小禾","role":"地图设计","parent":"editor"},
        {"id":"review","name":"知夏","role":"内容复核","parent":"editor"}
      ],
      "events": [
        {"at":0,"type":"start","agent":"editor","run":"issue","task":"编排本期周报，重点比较周末与工作日的骑行路线。"},
        {"at":12000,"type":"action","run":"issue","text":"确定统计单位为完整骑行行程，路线图只展示汇总数据。"},
        {"at":20000,"type":"start","agent":"data","run":"count","task":"比较三条候选路线的周末骑行量，给出可用于制图的统计表。"},
        {"at":38000,"type":"action","run":"count","text":"按出发时间分组，分离工作日与周末样本。"},
        {"at":47000,"type":"start","agent":"route","run":"story","task":"整理沿河线、环湖线与老城线的路线介绍。"},
        {"at":58000,"type":"start","agent":"audit","run":"clean","task":"核查重复记录和缺少终点的行程。"},
        {"at":67000,"type":"message","from":"route","to":"map","text":"请给三条路线分别留出名称和距离标注的位置。","receivedAt":71000},
        {"at":79000,"type":"start","agent":"map","run":"base","task":"绘制三条路线的底图，预留图例和数据标签。"},
        {"at":91000,"type":"action","run":"count","text":"对齐三条路线的统计窗口，发现沿河线有重复行程。"},
        {"at":105000,"type":"depends","from":"data","to":"audit","text":"等去重清单返回后再确定路线排名。","resolvedAt":184000},
        {"at":113000,"type":"action","run":"clean","text":"对比行程编号和时间戳，标记 12 条重复记录。"},
        {"at":128000,"type":"action","run":"base","text":"完成河岸和湖区轮廓，调整三条路线的线型。"},
        {"at":145000,"type":"action","run":"story","text":"补齐路线长度和起点描述，统一地名。"},
        {"at":162000,"type":"message","from":"audit","to":"data","text":"重复记录集中在沿河线，已核对原始计数。","receivedAt":165000},
        {"at":180000,"type":"finish","run":"clean","result":"排除 12 条重复行程和 3 条不完整记录。"},
        {"at":196000,"type":"action","run":"count","text":"用校验后的记录重算三条路线的周末总量。"},
        {"at":213000,"type":"message","from":"data","to":"route","text":"沿河线周末共 860 次骑行，排名第一。","receivedAt":218000},
        {"at":222000,"type":"message","from":"data","to":"map","text":"图例按沿河、环湖、老城排序，计数为 860、720、540。","receivedAt":225000},
        {"at":236000,"type":"finish","run":"base","result":"完成三条路线的底图和图例布局。"},
        {"at":250000,"type":"finish","run":"count","result":"有效骑行共 2,120 次。沿河线居首，约占 41%。"},
        {"at":264000,"type":"action","run":"story","text":"把沿河线提到首段，并注明数据覆盖范围。"},
        {"at":278000,"type":"message","from":"editor","to":"map","text":"请为移动版增加紧凑图例，并突出沿河线。","receivedAt":279000},
        {"at":287000,"type":"start","agent":"map","run":"compact","task":"制作移动版路线图，核对标签的可读性。"},
        {"at":302000,"type":"start","agent":"review","run":"proof","task":"核对路线正文和两版地图中的数字。"},
        {"at":318000,"type":"finish","run":"story","result":"提交三条路线介绍和统计口径说明。"},
        {"at":325000,"type":"depends","from":"review","to":"map","text":"等待移动版路线图，核对图例与正文是否一致。","resolvedAt":419000},
        {"at":331000,"type":"action","run":"compact","text":"压缩图例间距，避免环湖线标记遮住地名。"},
        {"at":345000,"type":"start","agent":"data","run":"ratio","task":"复算沿河线比例，确认取整规则。"},
        {"at":356000,"type":"message","from":"review","to":"data","text":"正文用整数百分比，请确认 41% 的舍入方式。","receivedAt":359000},
        {"at":365000,"type":"action","run":"proof","text":"对照三条路线的总量，核实分母为 2,120。"},
        {"at":378000,"type":"message","from":"data","to":"review","text":"860 除以 2,120 约为 40.57%，四舍五入到整数是 41%。","receivedAt":379000},
        {"at":390000,"type":"finish","run":"ratio","result":"确认沿河线占比取整为 41%。"},
        {"at":406000,"type":"action","run":"compact","text":"检查窄屏标签和路线线型。"},
        {"at":415000,"type":"finish","run":"compact","result":"提交移动版地图，沿河线排名与图例一致。"},
        {"at":436000,"type":"action","run":"proof","text":"对照移动版图例，三条路线的顺序和数值均一致。"},
        {"at":454000,"type":"finish","run":"proof","result":"两版地图与正文核对完毕，无数字差异。"},
        {"at":468000,"type":"action","run":"issue","text":"整合路线介绍、统计说明和地图。"},
        {"at":480000,"type":"finish","run":"issue","result":"周报发布稿已完成，包含三条路线和两版地图。"}
      ]
    },
    {
      "id": "garden",
      "title": "社区花园导览",
      "summary": "模拟一次中途暂停录音、文案仍待核对的导览制作。",
      "agents": [
        {"id":"lead","name":"林间","role":"策划"},
        {"id":"writer","name":"芦苇","role":"撰稿","parent":"lead"},
        {"id":"audio","name":"雨声","role":"录音","parent":"lead"},
        {"id":"layout","name":"溪流","role":"排版","parent":"lead"}
      ],
      "events": [
        {"type":"start","at":0,"agent":"lead","run":"tour","task":"制作一份社区花园导览。"},
        {"type":"start","at":1400,"agent":"writer","run":"draft","task":"整理三种植物的讲解词。"},
        {"type":"start","at":2800,"agent":"audio","run":"sound","task":"录制入口环境音。"},
        {"type":"action","at":4100,"run":"sound","text":"检查风声和底噪。"},
        {"type":"abort","at":6200,"run":"sound","reason":"施工噪声过大，等待重新选取时段。"},
        {"type":"message","at":6900,"from":"audio","to":"lead","text":"建议换到花园东侧重新录制。"},
        {"type":"action","at":8400,"run":"draft","text":"写完初稿，等待核对花期。"},
        {"type":"depends","at":9000,"from":"layout","to":"writer","text":"排版需要已确认的讲解词。"}
      ]
    }
  ]
}
