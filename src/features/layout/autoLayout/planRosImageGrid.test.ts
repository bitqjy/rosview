import { describe, expect, it } from 'vitest';
import type { TopicInfo } from '@/core/types/ros';
import {
  classifyCameraSide,
  isDepthImageTopicName,
  planColorDepthCameraRows,
  planTwoByThreeImageRows,
} from '@/features/layout/autoLayout/planRosImageGrid';

describe('classifyCameraSide', () => {
  it('detects /camera/left|right|top/', () => {
    expect(classifyCameraSide('/camera/left/color/x')).toBe('left');
    expect(classifyCameraSide('/camera/right/color/x')).toBe('right');
    expect(classifyCameraSide('/camera/top/color/x')).toBe('top');
  });

  it('detects left/right tokens in underscore camera names', () => {
    expect(classifyCameraSide('/sensor/Left_Gripper_Camera_0/image/compressed')).toBe('left');
    expect(classifyCameraSide('/sensor/Right_Gripper_Camera_0/image/compressed')).toBe('right');
    expect(classifyCameraSide('/sensor/EgoCentric_Camera_0/image/compressed')).toBe('other');
  });
});

describe('isDepthImageTopicName', () => {
  it('matches /depth/ segments', () => {
    expect(isDepthImageTopicName('/camera/left/depth/image_raw')).toBe(true);
    expect(isDepthImageTopicName('/camera/left/color/image_raw')).toBe(false);
  });
});

describe('planColorDepthCameraRows', () => {
  it('fills two rows from one unified candidate pool', () => {
    const topics: TopicInfo[] = [
      { name: '/camera/left/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/left/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/right/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/right/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/top/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/top/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
    ];
    const { colorRow, depthRow } = planColorDepthCameraRows(topics);
    expect(colorRow.every((c) => c !== null)).toBe(true);
    expect(depthRow.every((c) => c !== null)).toBe(true);
    for (const row of [colorRow, depthRow]) {
      expect(classifyCameraSide(row[0]!)).toBe('left');
      expect(classifyCameraSide(row[1]!)).toBe('top');
      expect(classifyCameraSide(row[2]!)).toBe('right');
    }
  });

  it('shows up to six streams even when side tokens are missing', () => {
    const topics: TopicInfo[] = [
      { name: '/sensor/Left_Gripper_Camera_0/image/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/sensor/Right_Gripper_Camera_0/image/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/sensor/EgoCentric_Camera_0/image/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/sensor/EgoCentric_Camera_1/image/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/io/pose/Gripper/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/io/depth/EgoCentric_Camera/color/compressed', type: 'sensor_msgs/msg/CompressedImage' },
    ];
    const { colorRow, depthRow } = planColorDepthCameraRows(topics);
    const picked = [...colorRow, ...depthRow].filter((name): name is string => name != null);
    expect(new Set(picked).size).toBe(6);
    expect(picked).toContain('/sensor/Left_Gripper_Camera_0/image/compressed');
    expect(picked).toContain('/sensor/Right_Gripper_Camera_0/image/compressed');
    expect(picked).toContain('/sensor/EgoCentric_Camera_0/image/compressed');
    expect(picked).toContain('/sensor/EgoCentric_Camera_1/image/compressed');
    expect(picked).toContain('/io/pose/Gripper/compressed');
    expect(picked).toContain('/io/depth/EgoCentric_Camera/color/compressed');
  });
});

describe('planTwoByThreeImageRows', () => {
  it('places left and right in column slots for each row when streams exist', () => {
    const topics: TopicInfo[] = [
      { name: '/camera/left/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/left/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/right/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/right/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/top/color/a/compressed', type: 'sensor_msgs/msg/CompressedImage' },
      { name: '/camera/top/depth/z/compressed', type: 'sensor_msgs/msg/CompressedImage' },
    ];
    const rows = planTwoByThreeImageRows(topics);
    expect(rows).toHaveLength(2);
    expect(rows[0].every((c) => c !== null)).toBe(true);
    expect(rows[1].every((c) => c !== null)).toBe(true);
    for (const row of rows) {
      expect(classifyCameraSide(row[0]!)).toBe('left');
      expect(classifyCameraSide(row[1]!)).toBe('top');
      expect(classifyCameraSide(row[2]!)).toBe('right');
    }
  });

  it('places the three active ffmpeg streams into left, center, right slots', () => {
    const topics: TopicInfo[] = [
      { name: '/left/right_ir/image_raw/ffmpeg', type: 'ffmpeg_image_transport_msgs/msg/FFMPEGPacket', messageCount: 1 },
      { name: '/xr_video_topic/ffmpeg', type: 'ffmpeg_image_transport_msgs/msg/FFMPEGPacket', messageCount: 7825 },
      { name: '/left/color/image_raw/ffmpeg', type: 'ffmpeg_image_transport_msgs/msg/FFMPEGPacket', messageCount: 4897 },
      { name: '/right/color/image_raw/ffmpeg', type: 'ffmpeg_image_transport_msgs/msg/FFMPEGPacket', messageCount: 4894 },
      { name: '/right/right_ir/image_raw/ffmpeg', type: 'ffmpeg_image_transport_msgs/msg/FFMPEGPacket', messageCount: 1 },
    ];

    expect(planTwoByThreeImageRows(topics)[0]).toEqual([
      '/left/color/image_raw/ffmpeg',
      '/xr_video_topic/ffmpeg',
      '/right/color/image_raw/ffmpeg',
    ]);
  });
});
